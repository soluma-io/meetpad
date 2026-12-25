import { describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import type { Cipher } from "@/lib/crypto/encryption";
import type { Env } from "@/lib/env";
import { getProvider } from "@/lib/integrations/registry";
import type { EmailRequest } from "@/lib/jobs/queues";
import { createIntegrationDeps } from "./deps";

// The owner's row, whatever the query: these tests are about the mail, not the lookup.
const db = { select: () => ({ from: () => ({ where: async () => [{ name: "Ada", email: "ada@example.com" }] }) }) } as unknown as Database;

function depsWith(oidcName: string | null) {
  const sent: EmailRequest[] = [];
  const env = { APP_URL: "https://cal.example.com", ALLOW_PRIVATE_NETWORK_INTEGRATIONS: false, oauth: {}, oidc: oidcName ? { name: oidcName } : null } as unknown as Env;
  const deps = createIntegrationDeps({ db, env, cipher: {} as Cipher, sendEmail: async (email) => void sent.push(email), appUrl: async () => "https://cal.example.com" });
  return { deps, sent };
}

const info = (provider: string, label: string) => ({ userId: "u1", credentialId: "c1", provider: getProvider(provider), label });

describe("the calendar problem mails say what kind of connection it is, so the worker words its name", () => {
  it("a sign-in calendar: its kind and the sign-in provider's own name, next to the English name for an older worker", async () => {
    const { deps, sent } = depsWith("Acme ID");
    await deps.onCredentialInvalid(info("oidc_caldav", "ada@example.com"));
    await deps.onCredentialUnreadable!(info("oidc_caldav", "ada@example.com"));
    expect(sent.map((e) => [e.template, e.props])).toEqual([
      ["integration-error", expect.objectContaining({ provider: "Acme ID calendar", providerKind: "signIn", signInWith: "Acme ID" })],
      ["calendar-unreadable", expect.objectContaining({ provider: "Acme ID calendar", providerKind: "signIn", signInWith: "Acme ID" })],
    ]);
  });

  it("a sign-in calendar with sign-in no longer set up: its kind, no name", async () => {
    const { deps, sent } = depsWith(null);
    await deps.onCredentialUnreadable!(info("oidc_caldav", "ada@example.com"));
    expect(sent[0].props).toMatchObject({ provider: "Single sign-on calendar", providerKind: "signIn" });
    expect(sent[0].props).not.toHaveProperty("signInWith");
  });

  it("an ICS feed: its kind", async () => {
    const { deps, sent } = depsWith("Acme ID");
    await deps.onCredentialInvalid(info("ics_feed", "example.org · abcdef12"));
    await deps.onCredentialUnreadable!(info("ics_feed", "example.org · abcdef12"));
    for (const email of sent) expect(email.props).toMatchObject({ provider: "ICS feed (read-only)", providerKind: "feed" });
    for (const email of sent) expect(email.props).not.toHaveProperty("signInWith");
  });

  it("a brand keeps its name, with no kind", async () => {
    const { deps, sent } = depsWith("Acme ID");
    await deps.onCredentialUnreadable!(info("google", "ada@gmail.com"));
    expect(sent[0].props).not.toHaveProperty("providerKind");
    expect(sent[0].props).not.toHaveProperty("signInWith");
  });
});
