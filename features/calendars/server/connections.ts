import { personalOf } from "@/features/event-types/server/service";
import { and, asc, eq, inArray, isNotNull, isNull, notInArray } from "drizzle-orm";
import type { Database } from "@/db/client";
import { connectedCalendar, credential, destinationCalendar, eventType, eventTypeConflictCalendar, profileSettings } from "@/db/schema";
import type { Env } from "@/lib/env";
import { getProvider, isProviderId, providerDisplayName } from "@/lib/integrations/registry";
import type { ProviderDefinition, ProviderId } from "@/lib/integrations/types";
import { newId } from "@/lib/ids";
import { logger } from "@/lib/logger";
import { CREDENTIAL_WORKS, credentialLock, decryptCredential, type IntegrationDeps, UNREADABLE_AFTER_MS, withCredential } from "./credentials";

export class ConnectionError extends Error {
  /** DELEGATED: connected by the organization (INT-020); only an admin removes it, with the delegation. */
  constructor(public readonly code: "NOT_FOUND" | "READ_ONLY" | "NO_CALENDARS" | "DELEGATED") {
    super(code);
    this.name = "ConnectionError";
  }
}

type ListedCalendar = Awaited<ReturnType<NonNullable<ProviderDefinition<unknown>["calendar"]>["listCalendars"]>>[number];

/**
 * Reconciles connected_calendar rows with the provider's list. An empty list from a calendar
 * provider is treated as a glitch, not "delete everything": settings survive a bad response.
 */
export async function reconcileCalendars(deps: IntegrationDeps, credentialId: string, calendars: readonly ListedCalendar[]): Promise<void> {
  const [row] = await deps.db.select().from(credential).where(eq(credential.id, credentialId));
  if (!row) return; // removed meanwhile
  const provider = getProvider(row.provider);
  if (provider.calendar && calendars.length === 0) {
    logger.warn("calendar.list_empty", { credentialId, provider: row.provider });
    return;
  }
  const readOnlyProvider = provider.auth === "ics_url";
  // Providers without a "primary" notion (CalDAV) check every calendar by default: missing a
  // conflict silently double-books, while an extra checked calendar is merely conservative.
  const hasPrimary = calendars.some((c) => c.primary);
  await deps.db.transaction(async (tx) => {
    for (const cal of calendars) {
      await tx
        .insert(connectedCalendar)
        .values({
          id: newId(),
          credentialId,
          userId: row.userId,
          externalId: cal.externalId,
          name: cal.name,
          color: cal.color ?? null,
          readOnly: cal.readOnly || readOnlyProvider,
          isPrimary: Boolean(cal.primary),
          // Sensible defaults: the primary calendar (or a feed) blocks availability.
          checkConflicts: Boolean(cal.primary) || readOnlyProvider || !hasPrimary,
        })
        .onConflictDoUpdate({
          target: [connectedCalendar.credentialId, connectedCalendar.externalId],
          set: { name: cal.name, color: cal.color ?? null, readOnly: cal.readOnly || readOnlyProvider, isPrimary: Boolean(cal.primary) },
        });
    }
    const keep = calendars.map((c) => c.externalId);
    await tx
      .delete(connectedCalendar)
      .where(and(eq(connectedCalendar.credentialId, credentialId), keep.length ? notInArray(connectedCalendar.externalId, keep) : undefined));
  });
}

/** Pulls the calendar list from the provider and reconciles connected_calendar rows. */
export async function syncCalendarList(deps: IntegrationDeps, credentialId: string): Promise<void> {
  const calendars = await withCredential(deps, credentialId, async (ctx, provider) => (provider.calendar ? provider.calendar.listCalendars(ctx) : []));
  await reconcileCalendars(deps, credentialId, calendars);
}

/** Lists calendars with a credential that is not stored yet: verification before any write. */
async function verifyPayload(deps: IntegrationDeps, provider: ProviderDefinition<unknown>, payload: unknown): Promise<ListedCalendar[]> {
  if (!provider.calendar) return [];
  // Freshly issued tokens need no refresh, so there is nothing to save here.
  const calendars = await provider.calendar.listCalendars({
    credential: payload,
    fetch: deps.fetchFor(provider),
    saveCredential: async () => undefined,
    env: deps.env,
  });
  if (calendars.length === 0) throw new ConnectionError("NO_CALENDARS");
  return calendars;
}

type ConnectInput = {
  userId: string;
  provider: ProviderDefinition<unknown>;
  label: string;
  payload: unknown;
  /**
   * Replace an existing connection's payload before verifying (INT-017): tokens from a sign-in
   * are the newest of a rotating pair and must be kept even when listing fails right now. A new
   * connection is still created only after verification.
   */
  storeFirst?: boolean;
};

/**
 * Connects (or reconnects) an account (INT-006/007): the new credential is verified by listing
 * calendars *before* anything is written, so a failed reconnect never replaces a working
 * credential (except with `storeFirst`). One credential per (user, provider, label), enforced by
 * a unique index.
 */
export async function connectAccount(deps: IntegrationDeps, input: ConnectInput): Promise<string> {
  const payload = input.provider.credentialSchema.parse(input.payload);
  const label = input.label.slice(0, 300);
  const key = { userId: input.userId, provider: input.provider.id, label };
  const stored = input.storeFirst ? await replacePayload(deps, key, payload) : undefined;
  const calendars = await verifyPayload(deps, input.provider, payload);
  const credentialId = stored ?? (await savePayload(deps, key, payload));
  await reconcileCalendars(deps, credentialId, calendars);
  await ensureDestination(deps.db, input.userId);
  return credentialId;
}

type CredentialKey = { userId: string; provider: ProviderId; label: string };

const byKey = (key: CredentialKey) => and(eq(credential.userId, key.userId), eq(credential.provider, key.provider), eq(credential.label, key.label));

/** Inserts the credential, or replaces the payload of the existing one and clears its errors. */
async function savePayload(deps: IntegrationDeps, key: CredentialKey, payload: unknown): Promise<string> {
  return deps.db.transaction(async (tx) => {
    const id = newId();
    const [inserted] = await tx
      .insert(credential)
      .values({ id, ...key, encryptedPayload: deps.cipher.encrypt(JSON.stringify(payload), id) })
      .onConflictDoNothing({ target: [credential.userId, credential.provider, credential.label] })
      .returning({ id: credential.id });
    if (inserted) return inserted.id;
    const [existing] = await tx.select({ id: credential.id }).from(credential).where(byKey(key)).for("update");
    // Connecting an account the organization connected makes it the person's own (INT-020).
    await tx
      .update(credential)
      .set({ encryptedPayload: deps.cipher.encrypt(JSON.stringify(payload), existing.id), ...CREDENTIAL_WORKS, delegationCredentialId: null })
      .where(eq(credential.id, existing.id));
    return existing.id;
  });
}

/**
 * Replaces an existing credential's payload and clears its errors, under the lock token refreshes
 * take; undefined when there is none.
 */
async function replacePayload(deps: IntegrationDeps, key: CredentialKey, payload: unknown): Promise<string | undefined> {
  return deps.db.transaction(async (tx) => {
    const [existing] = await tx.select({ id: credential.id }).from(credential).where(byKey(key));
    if (!existing) return undefined;
    await credentialLock(tx, existing.id);
    const updated = await tx
      .update(credential)
      .set({ encryptedPayload: deps.cipher.encrypt(JSON.stringify(payload), existing.id), ...CREDENTIAL_WORKS, delegationCredentialId: null })
      .where(eq(credential.id, existing.id))
      .returning({ id: credential.id });
    return updated[0]?.id;
  });
}

/** Chooses a default destination: the first writable primary (else writable) calendar. */
export async function ensureDestination(db: Database, userId: string): Promise<void> {
  const [current] = await db.select().from(destinationCalendar).where(eq(destinationCalendar.userId, userId));
  if (current) return;
  const candidates = await db
    .select({ id: connectedCalendar.id, isPrimary: connectedCalendar.isPrimary })
    .from(connectedCalendar)
    .where(and(eq(connectedCalendar.userId, userId), eq(connectedCalendar.readOnly, false)))
    .orderBy(asc(connectedCalendar.createdAt));
  const pick = candidates.find((c) => c.isPrimary) ?? candidates[0];
  if (pick) await db.insert(destinationCalendar).values({ userId, connectedCalendarId: pick.id }).onConflictDoNothing();
}

export type ConnectionView = {
  id: string;
  provider: ProviderId;
  providerName: string;
  /** Connected by signing in (INT-017): signing in again reconnects it. */
  viaSignIn: boolean;
  /** Connected by the organization (INT-020): the person picks calendars but cannot disconnect it. */
  delegated: boolean;
  label: string;
  invalid: boolean;
  lastError: string | null;
  /** Every read of its calendars has failed for longer than UNREADABLE_AFTER_MS: its times count as busy. */
  unreadable: boolean;
  calendars: { id: string; name: string; color: string | null; readOnly: boolean; checkConflicts: boolean; isDestination: boolean }[];
};

/** `env` gives names that depend on the instance (e.g. the sign-in provider's); else the static ones. */
export async function listConnections(db: Database, userId: string, env?: Env, now = Date.now()): Promise<ConnectionView[]> {
  const [creds, calendars, [destination], checked] = await Promise.all([
    db.select().from(credential).where(eq(credential.userId, userId)).orderBy(asc(credential.createdAt)),
    db.select().from(connectedCalendar).where(eq(connectedCalendar.userId, userId)).orderBy(asc(connectedCalendar.name)),
    db.select().from(destinationCalendar).where(eq(destinationCalendar.userId, userId)),
    checkedCredentials(db, userId),
  ]);
  return creds.map((c) => ({
    id: c.id,
    provider: c.provider as ProviderId,
    providerName: env ? providerDisplayName(getProvider(c.provider), env) : getProvider(c.provider).name,
    viaSignIn: Boolean(getProvider(c.provider).viaSignIn),
    delegated: c.delegationCredentialId !== null,
    label: c.label,
    invalid: c.invalidAt !== null,
    lastError: c.lastError,
    unreadable: checked.has(c.id) && isUnreadable(c, now),
    calendars: calendars
      .filter((cal) => cal.credentialId === c.id)
      .map((cal) => ({
        id: cal.id,
        name: cal.name,
        color: cal.color,
        readOnly: cal.readOnly,
        checkConflicts: cal.checkConflicts,
        isDestination: destination?.connectedCalendarId === cal.id,
      })),
  }));
}

async function ownedCalendar(db: Database, userId: string, calendarId: string) {
  const [cal] = await db
    .select()
    .from(connectedCalendar)
    .where(and(eq(connectedCalendar.id, calendarId), eq(connectedCalendar.userId, userId)));
  if (!cal) throw new ConnectionError("NOT_FOUND");
  return cal;
}

export async function setConflictCheck(db: Database, userId: string, calendarId: string, enabled: boolean): Promise<void> {
  await ownedCalendar(db, userId, calendarId);
  await db.update(connectedCalendar).set({ checkConflicts: enabled }).where(eq(connectedCalendar.id, calendarId));
}

export async function setDestination(db: Database, userId: string, calendarId: string | null): Promise<void> {
  if (calendarId === null) {
    await db.delete(destinationCalendar).where(eq(destinationCalendar.userId, userId));
    return;
  }
  const cal = await ownedCalendar(db, userId, calendarId);
  if (cal.readOnly) throw new ConnectionError("READ_ONLY");
  await db
    .insert(destinationCalendar)
    .values({ userId, connectedCalendarId: calendarId })
    .onConflictDoUpdate({ target: destinationCalendar.userId, set: { connectedCalendarId: calendarId } });
}

/**
 * Removes a connection. Removing the calendars from the sign-in provider (INT-017) also turns them
 * off for later sign-ins, in the same transaction, so a sign-in running meanwhile can tell.
 */
export async function disconnectAccount(db: Database, userId: string, credentialId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(credential)
      .where(and(eq(credential.id, credentialId), eq(credential.userId, userId), isNull(credential.delegationCredentialId)))
      .returning({ provider: credential.provider });
    if (!deleted) {
      const [delegated] = await tx.select({ id: credential.id }).from(credential).where(and(eq(credential.id, credentialId), eq(credential.userId, userId)));
      throw new ConnectionError(delegated ? "DELEGATED" : "NOT_FOUND");
    }
    if (isProviderId(deleted.provider) && getProvider(deleted.provider).viaSignIn) {
      await tx
        .insert(profileSettings)
        .values({ userId, calendarFromSignIn: false })
        .onConflictDoUpdate({ target: profileSettings.userId, set: { calendarFromSignIn: false } });
    }
  });
  await ensureDestination(db, userId);
}

// ---------------------------------------------------------------------------- per event type (INT-006/007)

export type EventTypeCalendarSettings = { conflictCalendarIds: string[]; destinationCalendarId: string | null };

export async function getEventTypeCalendars(db: Database, eventTypeId: string): Promise<EventTypeCalendarSettings> {
  const [rows, [et]] = await Promise.all([
    db.select().from(eventTypeConflictCalendar).where(eq(eventTypeConflictCalendar.eventTypeId, eventTypeId)),
    db.select({ destination: eventType.destinationCalendarId }).from(eventType).where(eq(eventType.id, eventTypeId)),
  ]);
  return { conflictCalendarIds: rows.map((r) => r.connectedCalendarId), destinationCalendarId: et?.destination ?? null };
}

/** Empty `conflictCalendarIds` = use the account-level defaults. */
export async function setEventTypeCalendars(db: Database, userId: string, eventTypeId: string, settings: EventTypeCalendarSettings): Promise<void> {
  const [et] = await db.select({ id: eventType.id }).from(eventType).where(and(eq(eventType.id, eventTypeId), personalOf(userId)));
  if (!et) throw new ConnectionError("NOT_FOUND");
  const ids = [...new Set(settings.conflictCalendarIds)];
  const owned = ids.length
    ? await db.select({ id: connectedCalendar.id }).from(connectedCalendar).where(and(eq(connectedCalendar.userId, userId), inArray(connectedCalendar.id, ids)))
    : [];
  if (owned.length !== ids.length) throw new ConnectionError("NOT_FOUND");
  if (settings.destinationCalendarId) {
    const dest = await ownedCalendar(db, userId, settings.destinationCalendarId);
    if (dest.readOnly) throw new ConnectionError("READ_ONLY");
  }
  await db.transaction(async (tx) => {
    await tx.delete(eventTypeConflictCalendar).where(eq(eventTypeConflictCalendar.eventTypeId, eventTypeId));
    if (ids.length) await tx.insert(eventTypeConflictCalendar).values(ids.map((connectedCalendarId) => ({ eventTypeId, connectedCalendarId })));
    await tx.update(eventType).set({ destinationCalendarId: settings.destinationCalendarId }).where(eq(eventType.id, eventTypeId));
  });
}

/**
 * The person's connections with a calendar that is checked for conflicts, by default or by an event
 * type: only those are read for busy times, so only those can block, and be said to be unreadable.
 */
/**
 * Whether a calendar this person checks for conflicts waits to be connected again: bookings can
 * overlap it until then (INT-012). Only the fact, for a team's managers; nothing about which or why.
 */
export async function hasUncheckedCalendar(db: Database, userId: string): Promise<boolean> {
  const [lost, checked] = await Promise.all([
    db.select({ id: credential.id }).from(credential).where(and(eq(credential.userId, userId), isNotNull(credential.invalidAt))),
    checkedCredentials(db, userId),
  ]);
  return lost.some((c) => checked.has(c.id));
}

async function checkedCredentials(db: Database, userId: string): Promise<Set<string>> {
  const [byDefault, byEventType] = await Promise.all([
    db.select({ id: connectedCalendar.credentialId }).from(connectedCalendar).where(and(eq(connectedCalendar.userId, userId), eq(connectedCalendar.checkConflicts, true))),
    db
      .select({ id: connectedCalendar.credentialId })
      .from(eventTypeConflictCalendar)
      .innerJoin(connectedCalendar, eq(connectedCalendar.id, eventTypeConflictCalendar.connectedCalendarId))
      .where(eq(connectedCalendar.userId, userId)),
  ]);
  return new Set([...byDefault, ...byEventType].map((r) => r.id));
}

/** A connection whose reads have all failed for longer than the grace period, and whose sign-in still holds. */
const isUnreadable = (c: { invalidAt: Date | null; unreadableSince: Date | null }, now: number) =>
  c.invalidAt === null && c.unreadableSince !== null && now - c.unreadableSince.getTime() >= UNREADABLE_AFTER_MS;

/** Connections to connect again or that cannot be read: the Availability count in the sidebar, and Home. */
export async function countCalendarsNeedingAttention(db: Database, userId: string, now = Date.now()): Promise<number> {
  const [rows, checked] = await Promise.all([
    db.select({ id: credential.id, invalidAt: credential.invalidAt, unreadableSince: credential.unreadableSince }).from(credential).where(eq(credential.userId, userId)),
    checkedCredentials(db, userId),
  ]);
  return rows.filter((r) => r.invalidAt !== null || (checked.has(r.id) && isUnreadable(r, now))).length;
}

export { decryptCredential };
