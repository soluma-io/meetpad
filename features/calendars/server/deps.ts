import { eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { user } from "@/db/schema";
import type { Cipher } from "@/lib/crypto/encryption";
import type { Env } from "@/lib/env";
import { providerDisplayName } from "@/lib/integrations/registry";
import type { ProviderDefinition } from "@/lib/integrations/types";
import { organizationAppUrl } from "@/lib/tenant/origin";
import type { EmailRequest } from "@/lib/jobs/queues";
import { CALENDARS_PATH } from "../components/display";
import { defaultFetchFor, type IntegrationDeps } from "./credentials";

/**
 * How a calendar problem mail names the connection. `provider` is the English name, which a worker
 * that doesn't know `providerKind` uses; a sign-in calendar (with its sign-in provider's name, when
 * sign-in is still set up) or an ICS feed also says its kind, so the worker words the name in the
 * reader's language. A brand (Google, Microsoft, CalDAV) keeps its name.
 */
function connectionNaming(provider: ProviderDefinition<unknown>, env: Env) {
  const named = { provider: providerDisplayName(provider, env) };
  if (provider.viaSignIn) return { ...named, providerKind: "signIn" as const, ...(env.oidc?.name && { signInWith: env.oidc.name }) };
  if (provider.id === "ics_feed") return { ...named, providerKind: "feed" as const };
  return named;
}

/**
 * Production wiring of the integration layer. `sendEmail` queues an email (sealed by the caller's
 * enqueue function); used to tell owners when a connection stops working or cannot be read (INT-012). `appUrl`
 * gives the base of the email's link when it is sent: the current organization's origin (its job's
 * or its request's, ADR-0023) unless the caller passes another.
 */
export function createIntegrationDeps(input: {
  db: Database;
  env: Env;
  cipher: Cipher;
  sendEmail: (email: EmailRequest) => Promise<void>;
  appUrl?: () => Promise<string>;
}): IntegrationDeps {
  const appUrl = input.appUrl ?? (() => organizationAppUrl(undefined, input.env.APP_URL));
  return {
    db: input.db,
    env: input.env,
    cipher: input.cipher,
    fetchFor: defaultFetchFor(input.env),
    now: () => Date.now(),
    async onCredentialUnreadable({ userId, provider, label }) {
      const [owner] = await input.db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId));
      if (!owner) return;
      await input.sendEmail({
        to: owner.email,
        template: "calendar-unreadable",
        props: { name: owner.name, ...connectionNaming(provider, input.env), account: label, url: `${await appUrl()}${CALENDARS_PATH}` },
      });
    },
    async onCredentialInvalid({ userId, provider, label }) {
      const [owner] = await input.db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId));
      if (!owner) return;
      await input.sendEmail({
        to: owner.email,
        template: "integration-error",
        props: { name: owner.name, ...connectionNaming(provider, input.env), account: label, url: `${await appUrl()}${CALENDARS_PATH}` },
      });
    },
  };
}
