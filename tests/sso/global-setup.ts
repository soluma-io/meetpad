import { randomUUID } from "node:crypto";
import { providerInputSchema } from "@/features/sso/schemas";
import { readIdentityProvider } from "@/features/sso/server/idp-config";
import { serviceProviderValues } from "@/lib/auth/saml";
import { selfSignedCertificate } from "../integration/fakes/x509";
import { closePool, lab, PROVIDERS, skewMeetpadClock, sql } from "./lab";

/**
 * MeetPad's SAML providers for the realm's clients, parsed the way the admin service parses them
 * (Keycloak's live metadata, or the manual fields for the provider with the wrong certificate).
 * The provider IDs are fixed because Keycloak's clients are configured from a file.
 */
export default async function globalSetup() {
  await skewMeetpadClock(0);
  const metadataXml = await (await fetch(`${lab.realmUrl}/protocol/saml/descriptor`)).text();
  await sql(`DELETE FROM rate_limit`);
  await sql(`DELETE FROM sso_provider`);
  const add = async (key: keyof typeof PROVIDERS, input: Record<string, unknown>) => {
    const provider = PROVIDERS[key];
    const sp = serviceProviderValues(lab.appUrl, provider.providerId);
    const parsed = readIdentityProvider(providerInputSchema.parse({ name: provider.name, domains: provider.domain, ...input }), sp.entityId);
    if (!parsed.ok) throw new Error(`${provider.name}: ${parsed.problem.message}`);
    await sql(`INSERT INTO sso_provider (id, provider_id, issuer, domain, saml_config, name) VALUES ($1, $2, $3, $4, $5, $6)`, [
      randomUUID(),
      provider.providerId,
      sp.entityId,
      provider.domain,
      JSON.stringify(parsed.config),
      provider.name,
    ]);
  };
  await add("acme", { source: "metadata", metadataXml, idpInitiated: true });
  await add("globex", { source: "metadata", metadataXml });
  await add("initech", { source: "metadata", metadataXml });
  await add("umbrella", {
    source: "manual",
    entityId: lab.realmUrl,
    ssoUrl: `${lab.realmUrl}/protocol/saml`,
    certificate: selfSignedCertificate("Not Keycloak").certificate,
  });
  await closePool();
}
