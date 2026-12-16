import { randomUUID } from "node:crypto";
import { providerInputSchema } from "@/features/sso/schemas";
import { readIdentityProvider } from "@/features/sso/server/idp-config";
import { serviceProviderValues } from "@/lib/auth/saml";
import { AUTHENTIK, closePool, lab, skewMeetpadClock, sql } from "./lab";

/**
 * MeetPad's SAML provider for authentik's "meetpad-saml" application (dev/authentik/meetpad-blueprint.yaml),
 * from the metadata authentik publishes for it, parsed the way the admin service parses it.
 */
export default async function globalSetup() {
  await skewMeetpadClock(0);
  const res = await fetch(`${lab.idpUrl}/application/saml/${AUTHENTIK.samlApp}/metadata/`);
  if (!res.ok) throw new Error(`authentik metadata: ${res.status}`);
  const metadataXml = await res.text();
  await sql(`DELETE FROM rate_limit`);
  await sql(`DELETE FROM sso_provider`);
  const sp = serviceProviderValues(lab.appUrl, AUTHENTIK.providerId);
  const input = providerInputSchema.parse({ name: "Fieldwork (authentik)", domains: AUTHENTIK.domain, source: "metadata", metadataXml, idpInitiated: true });
  const parsed = readIdentityProvider(input, sp.entityId);
  if (!parsed.ok) throw new Error(`authentik metadata refused: ${parsed.problem.message}`);
  await sql(`INSERT INTO sso_provider (id, provider_id, issuer, domain, saml_config, name) VALUES ($1, $2, $3, $4, $5, $6)`, [
    randomUUID(),
    AUTHENTIK.providerId,
    sp.entityId,
    AUTHENTIK.domain,
    JSON.stringify(parsed.config),
    "Fieldwork (authentik)",
  ]);
  await closePool();
}
