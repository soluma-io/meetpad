import { X509Certificate } from "node:crypto";
import { deriveSAMLIdentityProviderEntityID, type SAMLConfig } from "@better-auth/sso";
import { IdPMetadata } from "samlify";
import { IDP_INITIATED_LANDING } from "@/lib/auth/saml";
import type { ProviderInput } from "../schemas";

/**
 * Turns what an admin entered into the plugin's SAML configuration, parsing it the way sign-in
 * will (samlify, then the plugin's own IdP construction), so a provider that can't sign anyone in
 * is refused when it is saved, not at the first sign-in.
 */

export type IdpField = "metadataXml" | "entityId" | "ssoUrl" | "certificate";
export type IdpProblem = { field: IdpField; message: string };
export type IdpSummary = { entityId: string; ssoUrl: string; certificates: { fingerprint: string; notAfter: Date }[] };

type Parsed = { ok: true; config: SAMLConfig; summary: IdpSummary } | { ok: false; problem: IdpProblem };

const pemOf = (cert: string): string => {
  const body = cert.replace(/-----(BEGIN|END) CERTIFICATE-----/g, "").replace(/\s+/g, "");
  return `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)?.join("\n") ?? ""}\n-----END CERTIFICATE-----\n`;
};

function readCertificate(cert: string): { pem: string; fingerprint: string; notAfter: Date } | null {
  try {
    const pem = pemOf(cert);
    const x509 = new X509Certificate(pem);
    return { pem, fingerprint: x509.fingerprint256, notAfter: new Date(x509.validTo) };
  } catch {
    return null;
  }
}

const WANTS_SIGNED_REQUESTS = /(<(?:[\w.-]+:)?IDPSSODescriptor\b[^>]*?\bWantAuthnRequestsSigned\s*=\s*)(["'])true\2/g;

/**
 * MeetPad sends unsigned AuthnRequests. Some identity providers publish `WantAuthnRequestsSigned`
 * for the whole server while each app decides (Keycloak's realm metadata always says true; its
 * client setting "Client signature required" is what counts), and samlify would then try to sign
 * with a key MeetPad doesn't have. The stored metadata says false; an identity provider that
 * really requires signed requests refuses the sign-in on its side, with its own message.
 */
const withoutSignedRequests = (xml: string): string => xml.replace(WANTS_SIGNED_REQUESTS, '$1"false"');

const asList = (value: string | string[] | undefined): string[] => (Array.isArray(value) ? value.flat() : value ? [value] : []);

function fromMetadata(pasted: string, spEntityId: string): Parsed {
  const xml = withoutSignedRequests(pasted);
  const refuse = (message: string): Parsed => ({ ok: false, problem: { field: "metadataXml", message } });
  // samlify reads any XML without complaint; metadata has an EntityDescriptor element.
  if (!/<(?:[\w.-]+:)?EntityDescriptor[\s>/]/.test(xml)) return refuse("This is not SAML identity provider metadata");
  let meta: ReturnType<typeof IdPMetadata>;
  try {
    meta = IdPMetadata(xml);
  } catch {
    return refuse("This is not SAML identity provider metadata");
  }
  const entityId = meta.getEntityID();
  if (!entityId) return refuse("The metadata has no entity ID");
  const ssoUrl = meta.getSingleSignOnService("redirect");
  if (typeof ssoUrl !== "string" || !ssoUrl) return refuse("The metadata has no HTTP-Redirect sign-in URL");
  if (meta.isWantAuthnRequestsSigned()) return refuse("The identity provider wants signed sign-in requests, which MeetPad does not send");
  const certificates = asList(meta.getX509Certificate("signing")).map(readCertificate);
  if (certificates.length === 0) return refuse("The metadata has no signing certificate");
  if (certificates.some((c) => c === null)) return refuse("A signing certificate in the metadata can't be read");
  const config: SAMLConfig = { issuer: spEntityId, entryPoint: ssoUrl, idpMetadata: { metadata: xml }, wantAssertionsSigned: false };
  return finish(config, { entityId, ssoUrl, certificates: certificates.flatMap((c) => (c ? [{ fingerprint: c.fingerprint, notAfter: c.notAfter }] : [])) }, "metadataXml");
}

function fromManual(input: Pick<ProviderInput, "entityId" | "ssoUrl" | "certificate">, spEntityId: string): Parsed {
  const cert = readCertificate(input.certificate);
  if (!cert) return { ok: false, problem: { field: "certificate", message: "This is not a PEM certificate" } };
  const config: SAMLConfig = {
    issuer: spEntityId,
    entryPoint: input.ssoUrl,
    idpMetadata: { entityID: input.entityId, cert: cert.pem },
    wantAssertionsSigned: false,
  };
  return finish(config, { entityId: input.entityId, ssoUrl: input.ssoUrl, certificates: [{ fingerprint: cert.fingerprint, notAfter: cert.notAfter }] }, "entityId");
}

/** The plugin builds the identity provider from the same config at sign-in; it must agree. */
function finish(config: SAMLConfig, summary: IdpSummary, field: IdpField): Parsed {
  try {
    if (deriveSAMLIdentityProviderEntityID(config) !== summary.entityId) throw new Error("entity ID mismatch");
  } catch {
    return { ok: false, problem: { field, message: "This identity provider configuration can't be used" } };
  }
  return { ok: true, config, summary };
}

/**
 * Neither form asks for signed assertions only (`wantAssertionsSigned: false`): samlify refuses a
 * response unless the Response or the Assertion carries a valid signature from these
 * certificates, and reads the person from the signed element.
 */
export function readIdentityProvider(input: ProviderInput, spEntityId: string): Parsed {
  const parsed = input.source === "metadata" ? fromMetadata(input.metadataXml, spEntityId) : fromManual(input, spEntityId);
  if (!parsed.ok || !input.idpInitiated) return parsed;
  return { ...parsed, config: { ...parsed.config, idpInitiatedCallbackUrl: IDP_INITIATED_LANDING } };
}

/** The summary of a stored configuration, for the list and the sheet. */
export function summarizeConfig(config: SAMLConfig): IdpSummary {
  const xml = config.idpMetadata?.metadata;
  if (xml) {
    const parsed = fromMetadata(xml, config.issuer);
    if (parsed.ok) return parsed.summary;
  }
  const certs = asList(config.idpMetadata?.cert ?? config.cert).map(readCertificate);
  return {
    entityId: config.idpMetadata?.entityID ?? "",
    ssoUrl: config.entryPoint,
    certificates: certs.flatMap((c) => (c ? [{ fingerprint: c.fingerprint, notAfter: c.notAfter }] : [])),
  };
}
