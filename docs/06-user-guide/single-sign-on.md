# Single sign-on with Keycloak and authentik

**Last updated:** 2026-12-08

Step-by-step setup of MeetPad's single sign-on at two self-hosted identity providers, Keycloak and
authentik, by SAML and by OpenID Connect. Both setups are tested: MeetPad's SSO lab
(`tests/sso/lab.sh`, see [Testing](../04-development/testing.md#single-sign-on-lab)) signs in
through Keycloak 26.8 and authentik 2026.8 configured exactly as below
(`dev/keycloak/meetpad-realm.json`, `dev/authentik/meetpad-blueprint.yaml`).

Which one?

- **SAML** is set up in MeetPad's **Settings > Access** with no restart, one provider per
  organisation, each with its email domains. People click **Sign in with SSO** and enter their work
  email. See [Administration › Single sign-on](./administration.md#single-sign-on).
- **OpenID Connect** is one provider for the whole server, set with `OIDC_*` variables and a
  restart. People click **Sign in with {OIDC_NAME}**. See
  [Self-hosting › Single sign-on (OIDC)](../03-architecture/self-hosting.md#single-sign-on-oidc).

Both can be on at once. Either way MeetPad makes the account at the first sign-in, and signing out
of MeetPad ends MeetPad's session only, not the one at the identity provider.

What MeetPad reads from the identity provider:

| | SAML | OpenID Connect |
|---|---|---|
| Who the person is | the NameID | `sub` |
| Email address | attribute `email`, else the NameID | `email` |
| Name | attributes `givenName` + `surname`, else `displayName` | `name`, else `preferred_username` |
| Groups and roles | not read: groups don't map to MeetPad roles or teams | not read |

## SAML

Start in MeetPad: **Settings > Access**, section **Single sign-on**, **Add provider**. The sheet
shows MeetPad's **Entity ID (audience)** and **ACS URL (reply URL)** before anything is saved.
Leave it open, set up the identity provider with those two values, then come back and paste the
identity provider's metadata.

### Keycloak (26)

In the realm's admin console:

1. **Clients > Create client**. **Client type**: SAML. **Client ID**: MeetPad's **Entity ID
   (audience)**. Next.
2. **Valid redirect URIs**: MeetPad's **ACS URL**. Save.
3. On the client's **Settings** tab, section **SAML capabilities**: **Name ID format** `email`, and
   **Force name ID format** on. Section **Signature and Encryption**: keep **Sign documents** on
   (Keycloak signs the whole response), and turn on **Sign assertions** too if you like. The
   algorithm must be RSA_SHA256 or stronger. Save.
4. On the **Keys** tab, turn **Client signature required** off. MeetPad doesn't sign its requests;
   with this on, Keycloak answers "Invalid requester".
5. On the **Advanced** tab, **Assertion Consumer Service POST Binding URL**: MeetPad's **ACS URL**.
   Save.
6. On the **Client scopes** tab, open the client's `…-dedicated` scope, **Configure a new mapper >
   User Property**, three times:

   | Name | Property | SAML Attribute Name | SAML Attribute NameFormat |
   |---|---|---|---|
   | email | `email` | `email` | Basic |
   | given name | `firstName` | `givenName` | Basic |
   | surname | `lastName` | `surname` | Basic |

7. The metadata to paste into MeetPad is the realm's: **Realm settings > General > Endpoints >
   SAML 2.0 Identity Provider Metadata**, at `https://{keycloak}/realms/{realm}/protocol/saml/descriptor`.
   It says `WantAuthnRequestsSigned="true"` for every client of the realm; MeetPad stores it as
   `false`, which is what step 4 set for this client.

Back in MeetPad's sheet: **Name**, **Email domains**, paste the metadata XML, **Save**.

Sign-in started from Keycloak (its account console's application list, or the link
`https://{keycloak}/realms/{realm}/protocol/saml/clients/{name}`): set **IDP-Initiated SSO URL
name** on the client's **Settings** tab to `{name}`, leave **IDP Initiated SSO Relay State**
empty, and in MeetPad turn on **Allow sign-in from the identity provider** for the provider. People
land on **Home**.

### authentik (2026.8)

In authentik's admin interface:

1. **Customization > Property Mappings > Create > SAML Provider Property Mapping**, twice.
   authentik's own default mappings send the `http://schemas.xmlsoap.org/…` claim names, which
   MeetPad doesn't read.

   | Name | SAML Attribute Name | Expression |
   |---|---|---|
   | MeetPad: email | `email` | `return request.user.email` |
   | MeetPad: displayName | `displayName` | `return request.user.name` |

2. **Applications > Applications > Create with provider**. Name it, pick **SAML Provider**, then:
   - **ACS URL**: MeetPad's **ACS URL**. **Service Provider Binding**: Post.
   - **Audience**: MeetPad's **Entity ID (audience)**.
   - **Signing Certificate**: a certificate with its key (such as *authentik Self-signed
     Certificate*); turn on **Sign assertions** and **Sign responses**.
   - Under **Advanced protocol settings**: **Property mappings**: the two above, and no others.
     **NameID Property Mapping**: *MeetPad: email*. Digest and signature algorithms SHA256.
3. The metadata to paste into MeetPad: the provider's **Download** button under **Metadata**, or
   `https://{authentik}/application/saml/{application slug}/metadata/`.

Sign-in started from authentik (the application's tile in the user's library, or
`https://{authentik}/application/saml/{application slug}/sso/binding/init/`): turn on **Allow
sign-in from the identity provider** for the provider in MeetPad. Leave the provider's **Default
relay state** empty.

### Checking it

Open MeetPad's sign-in page in a private window, **Sign in with SSO**, a work email in the
provider's domains, **Continue**. After the identity provider's sign-in you're on **Home**, and the
audit log shows the sign-in with **single sign-on**. If MeetPad shows "Single sign-on didn't
complete", the server log says why; the usual causes are a response that isn't signed, a changed
certificate (paste the metadata again), or the server's clock more than 5 minutes off.

## OpenID Connect

MeetPad's redirect URI is `{APP_URL}/api/auth/callback/oidc`. MeetPad uses the authorization code
flow with PKCE (S256), asks for `openid email profile`, and authenticates with the client secret in
the request body (`client_secret_post`). ID tokens must be signed with a key the provider
publishes (RS256, ES256 and the like; not HS256). A token is refused once it has expired by the
server's clock (with 30 seconds' grace), so keep both clocks synchronised.

### Keycloak (26)

1. **Clients > Create client**. **Client type**: OpenID Connect. **Client ID**: `meetpad`. Next.
2. **Client authentication** on; of the flows, **Standard flow** only. Next.
3. **Valid redirect URIs**: `https://cal.example.com/api/auth/callback/oidc`. **Web origins**: leave
   empty. Save.
4. On the **Advanced** tab, **Proof Key for Code Exchange Code Challenge Method**: S256 (optional:
   MeetPad always sends one).
5. On the **Credentials** tab, copy the **Client secret**.

Then on MeetPad's server, and restart:

```
OIDC_ISSUER=https://id.example.com/realms/{realm}
OIDC_CLIENT_ID=meetpad
OIDC_CLIENT_SECRET=…
OIDC_NAME=Keycloak
```

### authentik (2026.8)

1. **Applications > Applications > Create with provider**. Name it (the slug is part of the
   issuer), pick **OAuth2/OpenID Provider**, then:
   - **Client type**: Confidential. Note the **Client ID** and **Client Secret**.
   - **Redirect URIs**: Strict, `https://cal.example.com/api/auth/callback/oidc`.
   - **Signing Key**: pick one (such as *authentik Self-signed Certificate*). Without it authentik
     signs ID tokens with the client secret (HS256), which MeetPad refuses.
   - **Scopes**: the default `openid`, `email` and `profile`.
   - **Grant types** (under advanced settings): keep **Authorization code**. A provider made from a
     blueprint needs `grant_types: [authorization_code]` listed, or authentik answers `invalid_request`.
2. The issuer is shown on the provider's page as **OpenID Configuration Issuer**:
   `https://{authentik}/application/o/{application slug}/`.
3. authentik's default **email** scope sends `email_verified: false`. MeetPad still makes the
   account, but treats the address as unverified, and a team invitation can't be accepted until it
   is verified. To send `true`, give the provider a scope mapping for `email` that returns
   `"email_verified": True`.

```
OIDC_ISSUER=https://auth.example.com/application/o/meetpad/
OIDC_CLIENT_ID=…
OIDC_CLIENT_SECRET=…
OIDC_NAME=authentik
```

### Checking it

The sign-in page shows **Sign in with {OIDC_NAME}**. If the server can't read the provider's
discovery document at start, the button still shows and the server tries again at the next
sign-in; its log says why.

## Google Workspace and Microsoft Entra ID

Both work as SAML providers with the same two values from MeetPad's sheet, and their metadata:

- **Google Workspace**: Admin console, **Apps > Web and mobile apps > Add app > Add custom SAML
  app**. **ACS URL** and **Entity ID** from MeetPad; **Name ID format** EMAIL, **Name ID**
  *Basic Information > Primary email*; attribute mapping *Primary email* → `email`, *First name* →
  `givenName`, *Last name* → `surname`. Download the **IdP metadata** and paste it. Turn the app
  on for the people who should use it.
- **Microsoft Entra ID**: **Enterprise applications > New application > Create your own
  application** (non-gallery), **Single sign-on > SAML**. **Identifier (Entity ID)** and **Reply
  URL** from MeetPad. Under **Attributes & Claims**, add claims named `email` (user.mail),
  `givenName` (user.givenname) and `surname` (user.surname) with no namespace: Entra's defaults
  use `http://schemas.xmlsoap.org/…` names, which MeetPad doesn't read. Download **Federation
  Metadata XML** and paste it. Assign the users or groups.

Their own sign-in buttons (**Sign in with Google**, **Sign in with Microsoft**) are a separate
feature with their own variables; see the [Self-hosting guide](../03-architecture/self-hosting.md).
These two setups are not part of the lab: no tenant runs in CI.
