import { and, asc, eq, gt, inArray, isNull, min, ne, notExists } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import {
  attendee,
  booking,
  connectedCalendar,
  funnelEvent,
  hostedAccount,
  type HostedAccountRow,
  instanceInvitation,
  organization,
  privateLink,
  teamInvitation,
  teamInviteLink,
  user,
} from "@/db/schema";
import { DEFAULT_ORGANIZATION_ID } from "@/db/schema/organization";
import { runAsTenant } from "@/db/tenant";
import { CALENDARS_PATH } from "@/features/calendars/components/display";
import type { TxEnqueue } from "@/features/platform/server/organizations";
import type { Cipher } from "@/lib/crypto/encryption";
import { sealEmail } from "@/lib/jobs/queues";
import { logger } from "@/lib/logger";
import { DAY_MS, hostedState, type HostedTerms } from "../state";
import { type FunnelStep, recordFunnel } from "./funnel";

/**
 * What a self-serve organization hears from its sign-up to its deletion (ADR-0024). The welcome is
 * queued with the organization; jobs/hosted-lifecycle.ts sends the rest every hour. Everything here
 * runs on the owner's connection and names the organization.
 *
 * `sent_stages` holds the names of the stages that were sent. Those that are true no more are taken
 * out again, here and as soon as a subscription pays, so a trial that was made longer, or an
 * organization that paid and stopped again, hears the next one.
 */

export type Stage = "calendar" | "ending" | "ended" | "deletion";

export type LifecycleAccount = Pick<HostedAccountRow, "createdAt" | "trialEndsAt" | "subscriptionStatus" | "endedAt" | "sentStages" | "deletionNoticeAt" | "pausedNoticeAt">;

export type LifecycleFacts = {
  hasCalendar: boolean;
  /** When the organization was last made active again after a suspension; null or left out when it never was. */
  servedSince?: Date | null;
};

const HOUR_MS = 60 * 60_000;
const CALENDAR_FROM_MS = 24 * HOUR_MS;
const CALENDAR_UNTIL_MS = 72 * HOUR_MS;
const ENDING_MS = 2 * DAY_MS;
/** Nothing is deleted sooner than this after the email that says so. */
export const NOTICE_MS = 2 * DAY_MS;

/**
 * The pause that ends in a deletion, and the notice given for it. A notice counts only for the day
 * it named: not one of an earlier pause, not one from before the data was kept for longer, and not
 * one from before a suspension, during which nobody could act on it.
 */
function endingPause(account: LifecycleAccount, terms: HostedTerms, now: number, servedSince?: Date | null) {
  const state = hostedState(account, terms, now);
  if (state.kind !== "paused" || state.deleteAt === null) return null;
  const noticeFrom = state.deleteAt - NOTICE_MS;
  const given = account.deletionNoticeAt?.getTime() ?? null;
  const counts = given !== null && given >= Math.max(noticeFrom, state.since, servedSince?.getTime() ?? 0);
  return { deleteAt: state.deleteAt, noticeFrom, notice: counts ? given : null };
}

/** The day the organization is deleted, as the emails name it: never sooner than two days after the notice. Null when it is kept. */
export function deletionDate(account: LifecycleAccount, terms: HostedTerms, now: number, servedSince?: Date | null): number | null {
  const pause = endingPause(account, terms, now, servedSince);
  return pause && Math.max(pause.deleteAt, (pause.notice ?? now) + NOTICE_MS);
}

/** Whether the organization may be deleted now: the day has passed, and the notice was given two days ago or more. */
export function deletionDue(account: LifecycleAccount, terms: HostedTerms, now: number, servedSince?: Date | null): boolean {
  const pause = endingPause(account, terms, now, servedSince);
  return pause !== null && pause.notice !== null && now >= pause.deleteAt && now >= pause.notice + NOTICE_MS;
}

/** The emails that are due now, in the order to send them. One whose time went by while no worker ran is not sent late. */
export function dueStages(account: LifecycleAccount, facts: LifecycleFacts, terms: HostedTerms, now: number): Stage[] {
  const state = hostedState(account, terms, now);
  const sent = (stage: Stage) => account.sentStages.includes(stage);
  const stages: Stage[] = [];
  const age = now - account.createdAt.getTime();
  if (state.kind !== "paused" && !facts.hasCalendar && age >= CALENDAR_FROM_MS && age < CALENDAR_UNTIL_MS && !sent("calendar")) stages.push("calendar");
  // Without billing the trial's end changes nothing, so there is nothing to announce.
  if (terms.billing && state.kind === "trial" && state.endsAt - now <= ENDING_MS && !sent("ending")) stages.push("ending");
  if (state.kind === "paused" && !sent("ended")) stages.push("ended");
  const pause = endingPause(account, terms, now, facts.servedSince);
  if (pause && pause.notice === null && now >= pause.noticeFrom) stages.push("deletion");
  return stages;
}

/** The sent stages that still hold: no pause or notice once it is over, no announced end for a trial that now runs on. */
export function standingStages(account: LifecycleAccount, terms: HostedTerms, now: number): string[] {
  const state = hostedState(account, terms, now);
  const over = new Set<string>(state.kind === "paused" ? [] : ["ended", "deletion"]);
  if (state.kind === "trial" && state.endsAt - now > ENDING_MS) over.add("ending");
  return account.sentStages.filter((stage) => !over.has(stage));
}

export type LifecycleDeps = {
  terms: HostedTerms;
  /** The cipher sealing with the organization's id (`cipher.forOrganization`). */
  cipher: (organizationId: string) => Cipher;
  /** Queues inside `tx`, as the organization `runAsTenant` names. */
  enqueue: TxEnqueue;
  /** The organization's own address (`organizationAppUrl`). */
  appUrl: (organizationId: string) => Promise<string>;
  now?: () => number;
};

/** The organization's account, its row locked until the caller's transaction ends, and the organization (locked too when asked). */
export async function lockHostedAccount(tx: Tx, organizationId: string, options: { organizationToo?: boolean } = {}) {
  const [account] = await tx.select().from(hostedAccount).where(eq(hostedAccount.organizationId, organizationId)).for("update");
  if (!account) return null;
  const read = tx
    .select({ name: organization.name, status: organization.status, servedSince: organization.statusChangedAt })
    .from(organization)
    .where(eq(organization.id, organizationId));
  const [org] = await (options.organizationToo ? read.for("update") : read);
  return org ? { account, org } : null;
}

const mark = (tx: Tx, organizationId: string, set: Partial<Pick<HostedAccountRow, "sentStages" | "deletionNoticeAt" | "pausedNoticeAt">>) =>
  tx.update(hostedAccount).set(set).where(eq(hostedAccount.organizationId, organizationId));

/** A pause that is over takes its email's date along, so the next one counts its days anew. */
const forgotten = (standing: string[]) => (standing.includes("ended") ? {} : { pausedNoticeAt: null });

/**
 * Queues the emails that are due to the organization's administrators and marks them sent, in one
 * transaction with the account's row locked: two workers send one email, and a crash leaves neither
 * the email nor the mark. Without an administrator to write to nothing is marked, so no deletion
 * follows a notice nobody got.
 */
export async function sendDueStages(db: Database, organizationId: string, deps: LifecycleDeps): Promise<Stage[]> {
  const appUrl = await deps.appUrl(organizationId);
  return runAsTenant(organizationId, () =>
    db.transaction(async (tx) => {
      const locked = await lockHostedAccount(tx, organizationId);
      if (!locked || locked.org.status !== "active") return [];
      const { account, org } = locked;
      const now = (deps.now ?? Date.now)();
      const [calendar] = await tx
        .select({ id: connectedCalendar.id })
        .from(connectedCalendar)
        .where(eq(connectedCalendar.organizationId, organizationId))
        .limit(1);
      const stages = dueStages(account, { hasCalendar: Boolean(calendar), servedSince: org.servedSince }, deps.terms, now);
      const standing = standingStages(account, deps.terms, now);
      if (stages.length === 0) {
        if (standing.length < account.sentStages.length) await mark(tx, organizationId, { sentStages: standing, ...forgotten(standing) });
        return [];
      }
      const admins = await tx
        .select({ email: user.email, timeZone: user.timeZone })
        .from(user)
        .where(and(eq(user.organizationId, organizationId), eq(user.role, "admin"), eq(user.emailVerified, true), isNull(user.disabledAt)))
        .orderBy(asc(user.createdAt), asc(user.id));
      if (admins.length === 0) {
        logger.warn("hosted.no_administrator", { organizationId });
        return [];
      }
      const deleteOn = deletionDate(account, deps.terms, now, org.servedSince) ?? undefined;
      const content: Record<Stage, { path: string; date?: number }> = {
        calendar: { path: CALENDARS_PATH },
        ending: { path: "/settings/billing", date: account.trialEndsAt.getTime() },
        ended: { path: "/settings/billing", date: deleteOn },
        deletion: { path: "/settings/billing", date: deleteOn },
      };
      await mark(tx, organizationId, {
        sentStages: [...new Set([...standing, ...stages])],
        ...forgotten(standing),
        ...(stages.includes("ended") && { pausedNoticeAt: new Date(now) }),
        ...(stages.includes("deletion") && { deletionNoticeAt: new Date(now) }),
      });
      const cipher = deps.cipher(organizationId);
      for (const stage of stages) {
        const { path, date } = content[stage];
        for (const { email, timeZone } of admins) {
          const props = { stage, organizationName: org.name, url: `${appUrl}${path}`, date, timeZone };
          await deps.enqueue(tx, "emailSend", sealEmail(cipher, { template: "hosted-lifecycle", to: email, props }));
        }
      }
      return stages;
    }),
  );
}

const earliest = (...times: (Date | null | undefined)[]): Date | null =>
  times.reduce<Date | null>((first, time) => (time && (!first || time < first) ? time : first), null);

/**
 * The steps of the funnel that the organization's own rows show, each with the time of the first
 * row, so the hour this runs in doesn't matter:
 * - `calendar_connected`: the first calendar anyone connected (a Zoom account is no calendar);
 * - `first_booking_received`: the first booking made for somebody without an account here, so an
 *   administrator trying their own page doesn't count. One a host made for a customer does: the
 *   database doesn't tell it from one made on the page;
 * - `first_event_shared`: no row says that a link was copied. The first single-use link made, or the
 *   first such booking through a booking page or an embed, is the earliest proof that an address
 *   was given to somebody;
 * - `teammate_invited`: the first invitation to the organization or a team, or the first invite
 *   link, after the sign-up (whose own administrator is recorded as an accepted invitation).
 * `billing_added` comes from the subscription instead.
 */
export async function recordDerivedSteps(db: Database, organizationId: string): Promise<void> {
  const [account] = await db.select({ createdAt: hostedAccount.createdAt }).from(hostedAccount).where(eq(hostedAccount.organizationId, organizationId));
  if (!account) return;
  const recorded = new Set((await db.select({ step: funnelEvent.step }).from(funnelEvent).where(eq(funnelEvent.organizationId, organizationId))).map((r) => r.step));

  const firstBooking = async (sources: ("web" | "embed" | "api")[]) => {
    const colleague = db
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.organizationId, organizationId), eq(user.email, attendee.email)));
    const [row] = await db
      .select({ at: min(booking.createdAt) })
      .from(booking)
      .innerJoin(attendee, and(eq(attendee.bookingId, booking.id), eq(attendee.isGuest, false)))
      .where(and(eq(booking.organizationId, organizationId), inArray(booking.source, sources), notExists(colleague)));
    return row.at;
  };
  const derived: Partial<Record<FunnelStep, () => Promise<Date | null>>> = {
    calendar_connected: async () => {
      const [row] = await db.select({ at: min(connectedCalendar.createdAt) }).from(connectedCalendar).where(eq(connectedCalendar.organizationId, organizationId));
      return row.at;
    },
    first_event_shared: async () => {
      const [row] = await db.select({ at: min(privateLink.createdAt) }).from(privateLink).where(eq(privateLink.organizationId, organizationId));
      return earliest(row.at, await firstBooking(["web", "embed"]));
    },
    first_booking_received: () => firstBooking(["web", "embed", "api"]),
    teammate_invited: async () => {
      const [person] = await db
        .select({ at: min(instanceInvitation.createdAt) })
        .from(instanceInvitation)
        .where(and(eq(instanceInvitation.organizationId, organizationId), gt(instanceInvitation.createdAt, account.createdAt)));
      const [member] = await db.select({ at: min(teamInvitation.createdAt) }).from(teamInvitation).where(eq(teamInvitation.organizationId, organizationId));
      const [link] = await db.select({ at: min(teamInviteLink.createdAt) }).from(teamInviteLink).where(eq(teamInviteLink.organizationId, organizationId));
      return earliest(person.at, member.at, link.at);
    },
  };
  for (const [step, firstTime] of Object.entries(derived) as [FunnelStep, () => Promise<Date | null>][]) {
    if (recorded.has(step)) continue;
    const at = await firstTime();
    if (at) await recordFunnel(db, organizationId, step, at);
  }
}

/** The self-serve organizations that are served now, by id. A suspended or cancelled one hears nothing and is never deleted. */
export async function servedHostedOrganizations(db: Database): Promise<string[]> {
  const rows = await db
    .select({ id: hostedAccount.organizationId })
    .from(hostedAccount)
    .innerJoin(organization, eq(organization.id, hostedAccount.organizationId))
    .where(and(eq(organization.status, "active"), ne(organization.id, DEFAULT_ORGANIZATION_ID)))
    .orderBy(asc(hostedAccount.organizationId));
  return rows.map((row) => row.id);
}
