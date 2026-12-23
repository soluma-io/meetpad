import { eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { user } from "@/db/schema";
import type { Cipher } from "@/lib/crypto/encryption";
import type { Env } from "@/lib/env";
import { providerDisplayName } from "@/lib/integrations/registry";
import { organizationAppUrl } from "@/lib/tenant/origin";
import type { EmailRequest } from "@/lib/jobs/queues";
import { CALENDARS_PATH } from "../components/display";
import { defaultFetchFor, type IntegrationDeps } from "./credentials";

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
        props: { name: owner.name, provider: providerDisplayName(provider, input.env), account: label, url: `${await appUrl()}${CALENDARS_PATH}` },
      });
    },
    async onCredentialInvalid({ userId, provider, label }) {
      const [owner] = await input.db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId));
      if (!owner) return;
      const signInWith = provider.viaSignIn ? input.env.oidc?.name : undefined;
      await input.sendEmail({
        to: owner.email,
        template: "integration-error",
        props: {
          name: owner.name,
          provider: providerDisplayName(provider, input.env),
          account: label,
          url: `${await appUrl()}${CALENDARS_PATH}`,
          ...(signInWith && { signInWith }),
        },
      });
    },
  };
}
