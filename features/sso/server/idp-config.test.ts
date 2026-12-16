import { IdPMetadata } from "samlify";
import { describe, expect, it } from "vitest";
import { allowsIdpInitiated } from "@/lib/auth/saml";
import { createTestIdp } from "@/tests/integration/fakes/saml-idp";
import { providerInputSchema } from "../schemas";
import { readIdentityProvider } from "./idp-config";

const read = (metadataXml: string) =>
  readIdentityProvider(providerInputSchema.parse({ name: "IdP", domains: "example.com", source: "metadata", metadataXml }), "https://meetpad.example/sp");

describe("readIdentityProvider: metadata (ADR-0020)", () => {
  it("calls XML without an EntityDescriptor not metadata", () => {
    expect(read("<not-metadata/>")).toMatchObject({ ok: false, problem: { field: "metadataXml", message: "This is not SAML identity provider metadata" } });
    expect(read("plain text")).toMatchObject({ ok: false, problem: { message: "This is not SAML identity provider metadata" } });
  });
  it("names what a metadata document lacks", () => {
    const xml = '<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata"><md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"/></md:EntityDescriptor>';
    expect(read(xml)).toMatchObject({ ok: false, problem: { message: "The metadata has no entity ID" } });
  });
});

describe("readIdentityProvider: what MeetPad stores (ADR-0020)", () => {
  const idp = createTestIdp();
  const parse = (draft: Record<string, unknown>) =>
    readIdentityProvider(providerInputSchema.parse({ name: "IdP", domains: "example.com", source: "metadata", metadataXml: idp.metadataXml, ...draft }), "https://meetpad.example/sp");

  it("accepts metadata that asks for signed requests for every app (Keycloak's realm metadata), and stores it without", () => {
    const parsed = parse({ metadataXml: idp.metadataXml.replace('WantAuthnRequestsSigned="false"', 'WantAuthnRequestsSigned="true"') });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const stored = parsed.config.idpMetadata?.metadata ?? "";
    expect(stored).toContain('WantAuthnRequestsSigned="false"');
    expect(IdPMetadata(stored).isWantAuthnRequestsSigned()).toBe(false);
    expect(parsed.summary.entityId).toBe(idp.entityId);
  });

  it("stores where an IdP-initiated sign-in lands only when the admin allows it", () => {
    const off = parse({});
    const on = parse({ idpInitiated: true });
    expect(off.ok && off.config.idpInitiatedCallbackUrl).toBeUndefined();
    expect(on.ok && on.config.idpInitiatedCallbackUrl).toBe("/home");
    expect(on.ok && allowsIdpInitiated(on.config)).toBe(true);
    expect(off.ok && allowsIdpInitiated(off.config)).toBe(false);
  });
});
