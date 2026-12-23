import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { getDb } from "@/db/client";
import { countWithoutTwoFactor, signupsSince } from "@/features/admin-users/server/service";
import { enabledSocialProviders } from "@/features/auth/server/queries";
import { BlocklistSection } from "@/features/blocklist/components/blocklist-section";
import { loadBlocklistSection } from "@/features/blocklist/server/loader";
import { AccessForm } from "@/features/instance/components/organization-forms";
import { resolveOidcOnly } from "@/features/instance/defaults";
import { loadInstanceSettings } from "@/features/instance/server/service";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
import { SsoSection } from "@/features/sso/components/sso-section";
import { loadSsoSection } from "@/features/sso/server/load";
import { organizationOidcProvider } from "@/features/sso/server/oidc-provider";
import { organizationSignInUrl } from "@/lib/tenant/origin";
import { requireAdmin } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("settings.nav.sections"))("access") };
}

const PATH = "/settings/access";
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Settings > Access (admins): sign-ups, sign-in (buttons, the identity provider only), the booking
 * check, the embed allow-list and the two-factor rule, then single sign-on (AUTH-007) and the
 * blocklist (ADM-015), each with its side panel addressed on this page. The organization's own
 * row; a setting it has not chosen shows the server's value as its default.
 */
export default async function AccessSettingsPage({ searchParams }: PageProps<"/settings/access">) {
  // The layout checks too, but a layout does not re-run on client navigation.
  const admin = await requireAdmin();
  const params = await searchParams;
  const db = getDb();
  const env = getEnv();
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  // Uncached: the page shows what was just saved.
  const [settings, provider, appUrl] = await Promise.all([loadInstanceSettings(db), organizationOidcProvider(db, env), organizationSignInUrl()]);
  // The organization's own identity provider (else OIDC_* for `default`), and the operator's lock on it.
  const oidcOnly = resolveOidcOnly(settings, { ...env, oidc: provider });
  const [signupsThisMonth, withoutTwoFactor, sso, blocklist] = await Promise.all([
    signupsSince(db, monthStart),
    countWithoutTwoFactor(db),
    loadSsoSection(db, { id: admin.id, role: admin.role ?? "user", name: admin.name, email: admin.email }, {
      appUrl, // SAML's ACS and metadata URLs are on the organization's sign-in host (ADR-0023)
      oidcOnly,
      sheet: one(params.sheet),
    }),
    loadBlocklistSection(db, admin.id, params),
  ]);
  return (
    <SettingsFrame>
      <AccessForm
        settings={settings}
        server={{
          signupMode: env.SIGNUP_MODE,
          captcha: env.CAPTCHA,
          oidcOnly: env.OIDC_ONLY,
          embedAllowedOrigins: env.EMBED_ALLOWED_ORIGINS,
          oidcProvider: provider?.name ?? null,
          oidcLocked: provider?.locked === true,
        }}
        providers={enabledSocialProviders(env)}
        signupsThisMonth={signupsThisMonth}
        withoutTwoFactor={withoutTwoFactor}
        oidcOnly={oidcOnly}
      />
      <SsoSection data={sso} baseHref={PATH} />
      <BlocklistSection data={blocklist} place={{ path: PATH }} />
    </SettingsFrame>
  );
}
