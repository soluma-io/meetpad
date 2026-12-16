import { randomBytes } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { SamlLib } from "samlify";
import { selfSignedCertificate, type TestKeyPair } from "./x509";

/**
 * A SAML 2.0 identity provider for tests, in process: it reads the AuthnRequest MeetPad redirects
 * to, and writes the Response a browser would post back, signed (or not) as a test needs.
 */

const RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
const REDIRECT = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";

export type SamlPerson = { nameId: string; email?: string; name?: string };

export type ResponseOptions = {
  /** Which element carries the signature; "none" sends it unsigned. */
  sign?: "assertion" | "response" | "both" | "none";
  /** Sign with another key than the one MeetPad trusts. */
  keys?: TestKeyPair;
  audience?: string;
  recipient?: string;
  destination?: string;
  inResponseTo?: string | null;
  issuer?: string;
  /** Validity window, relative to now. */
  notBeforeMs?: number;
  notOnOrAfterMs?: number;
};

const escapeXml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const certBody = (pem: string) => pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, "").replace(/\s+/g, "");
const samlId = () => `_${randomBytes(16).toString("hex")}`;

export function createTestIdp(entityId = "https://idp.example.test/metadata", ssoUrl = "https://idp.example.test/sso") {
  const keys = selfSignedCertificate("MeetPad Test IdP");

  const metadataXml = `<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${entityId}">
  <md:IDPSSODescriptor WantAuthnRequestsSigned="false" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certBody(keys.certificate)}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:SingleSignOnService Binding="${REDIRECT}" Location="${ssoUrl}"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;

  /** The AuthnRequest's ID and the RelayState from the redirect MeetPad sent the browser to. */
  function readRequest(url: string): { id: string; relayState: string | null; issuer: string | null; acsUrl: string | null } {
    const parsed = new URL(url);
    const encoded = parsed.searchParams.get("SAMLRequest");
    if (!encoded) throw new Error(`No SAMLRequest in ${url}`);
    const xml = inflateRawSync(Buffer.from(encoded, "base64")).toString("utf8");
    const id = /\bID="([^"]+)"/.exec(xml)?.[1];
    if (!id) throw new Error("AuthnRequest without an ID");
    return {
      id,
      relayState: parsed.searchParams.get("RelayState"),
      issuer: /<saml:Issuer[^>]*>([^<]+)</.exec(xml)?.[1] ?? null,
      acsUrl: /AssertionConsumerServiceURL="([^"]+)"/.exec(xml)?.[1] ?? null,
    };
  }

  /** A base64 SAMLResponse for `person`, as the identity provider would post it. */
  function respond(person: SamlPerson, sp: { entityId: string; acsUrl: string }, options: ResponseOptions = {}): { samlResponse: string; assertionId: string } {
    const now = Date.now();
    const at = (offset: number) => new Date(now + offset).toISOString();
    const assertionId = samlId();
    const issuer = escapeXml(options.issuer ?? entityId);
    const inResponseTo = options.inResponseTo ? ` InResponseTo="${escapeXml(options.inResponseTo)}"` : "";
    const recipient = escapeXml(options.recipient ?? sp.acsUrl);
    const notOnOrAfter = at(options.notOnOrAfterMs ?? 5 * 60_000);
    const attributes = [
      person.email && ["email", person.email],
      person.name && ["displayName", person.name],
    ]
      .filter((a): a is [string, string] => Array.isArray(a))
      .map(([name, value]) => `<saml:Attribute Name="${name}"><saml:AttributeValue>${escapeXml(value)}</saml:AttributeValue></saml:Attribute>`)
      .join("");
    const xml =
      `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${samlId()}" Version="2.0" IssueInstant="${at(0)}" Destination="${escapeXml(options.destination ?? sp.acsUrl)}"${inResponseTo}>` +
      `<saml:Issuer>${issuer}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
      `<saml:Assertion ID="${assertionId}" Version="2.0" IssueInstant="${at(0)}"><saml:Issuer>${issuer}</saml:Issuer>` +
      `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified">${escapeXml(person.nameId)}</saml:NameID>` +
      `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${notOnOrAfter}" Recipient="${recipient}"${inResponseTo}/></saml:SubjectConfirmation></saml:Subject>` +
      `<saml:Conditions NotBefore="${at(options.notBeforeMs ?? -60_000)}" NotOnOrAfter="${notOnOrAfter}"><saml:AudienceRestriction><saml:Audience>${escapeXml(options.audience ?? sp.entityId)}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
      `<saml:AuthnStatement AuthnInstant="${at(0)}" SessionIndex="${samlId()}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
      (attributes ? `<saml:AttributeStatement>${attributes}</saml:AttributeStatement>` : "") +
      `</saml:Assertion></samlp:Response>`;

    const signer = options.keys ?? keys;
    const base = { privateKey: signer.privateKey, signingCert: certBody(signer.certificate), signatureAlgorithm: RSA_SHA256, isBase64Output: false };
    const sign = options.sign ?? "assertion";
    let signed = xml;
    if (sign === "assertion" || sign === "both") {
      signed = SamlLib.constructSAMLSignature({
        ...base,
        rawSamlMessage: signed,
        referenceTagXPath: "/*[local-name(.)='Response']/*[local-name(.)='Assertion']",
        signatureConfig: { prefix: "ds", location: { reference: "/*[local-name(.)='Response']/*[local-name(.)='Assertion']/*[local-name(.)='Issuer']", action: "after" } },
      });
    }
    if (sign === "response" || sign === "both") {
      signed = SamlLib.constructSAMLSignature({
        ...base,
        rawSamlMessage: signed,
        isMessageSigned: true,
        signatureConfig: { prefix: "ds", location: { reference: "/*[local-name(.)='Response']/*[local-name(.)='Issuer']", action: "after" } },
      });
    }
    return { samlResponse: Buffer.from(signed).toString("base64"), assertionId };
  }

  return { entityId, ssoUrl, keys, metadataXml, readRequest, respond };
}

export type TestIdp = ReturnType<typeof createTestIdp>;
