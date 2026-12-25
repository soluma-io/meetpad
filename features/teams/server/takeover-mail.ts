import { inArray, sql } from "drizzle-orm";
import { fromDrizzle } from "pg-boss";
import type { Tx } from "@/db/client";
import { user } from "@/db/schema";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { enqueue } from "@/lib/jobs/enqueue";
import { sealEmail } from "@/lib/jobs/queues";
import { organizationAppUrl } from "@/lib/tenant/origin";

/** A member's own event type renamed and hidden so a managed template's copy could take its address (TEAM-008). */
export type TakenOver = { userId: string; eventTypeId: string; oldSlug: string; newSlug: string };

/**
 * One email per member whose event type was renamed for a managed template, queued in the transaction that renamed it,
 * so the rename and its mail are kept or dropped together. Every path that renames one sends it: the Assignment
 * screen, the API, a join and an attribute change (a template that takes addresses over, `managed_slug_takeover`).
 * The link is the current organization's (read only when something was taken over).
 */
export async function mailTakeovers(tx: Tx, takenOver: readonly TakenOver[]): Promise<void> {
  if (!takenOver.length) return;
  const cipher = cipherFromEnv(getEnv());
  const appUrl = await organizationAppUrl();
  const people = await tx.select({ id: user.id, email: user.email }).from(user).where(inArray(user.id, [...new Set(takenOver.map((t) => t.userId))]));
  const emailOf = new Map(people.map((p) => [p.id, p.email]));
  for (const t of takenOver) {
    const to = emailOf.get(t.userId);
    if (!to) continue;
    await enqueue(
      "emailSend",
      sealEmail(cipher, { to, template: "event-type-renamed", props: { oldSlug: t.oldSlug, newSlug: t.newSlug, url: `${appUrl}/event-types/${t.eventTypeId}` } }),
      { db: fromDrizzle(tx, sql) },
    );
  }
}
