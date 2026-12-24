import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import { eventType, user } from "@/db/schema";
import { activeOooFor, mayCover } from "./service";

/** What a booker may see: when the host is back and who covers. Never the reason or the note: either may be private. */
export type Forward = { until: number; to: { name: string; href: string } };

/**
 * The booking page's forwarding notice (AVL-009). Advisory only: it names who covers and links to
 * them, and never re-targets the link. Null when the host is not away at `now`, and also when they
 * named nobody, the one named has no page that answers, or they could no longer be picked (`mayCover`: they left
 * every team the host sees them in, or were disabled): being away is shown only to send people somewhere the host
 * chose, and could still choose.
 */
export async function forwardFor(db: Database, hostId: string, slug: string | null, now: number): Promise<Forward | null> {
  const entry = await activeOooFor(db, hostId, now);
  if (!entry) return null;
  if (!entry.forwardToUserId) return null;
  const [target] = await db
    .select({ id: user.id, name: user.name, username: user.username, disabledAt: user.disabledAt, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, entry.forwardToUserId));
  // Only someone with a booking page of their own (as `findPublicHost` asks): else no link that answers "not found".
  if (!target || target.disabledAt || !target.emailVerified || !target.username) return null;
  if (!(await mayCover(db, hostId, target.id))) return null;
  let href = `/${target.username}`;
  if (slug) {
    const [match] = await db
      .select({ id: eventType.id })
      .from(eventType)
      .where(
        and(
          eq(eventType.ownerUserId, target.id),
          isNull(eventType.teamId),
          eq(eventType.slug, slug),
          eq(eventType.enabled, true),
          eq(eventType.hidden, false),
          eq(eventType.linkOnly, false),
        ),
      );
    if (match) href = `/${target.username}/${slug}`;
  }
  return { until: entry.endAt.getTime(), to: { name: target.name, href } };
}
