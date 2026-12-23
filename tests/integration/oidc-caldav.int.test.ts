import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { account, credential, profileSettings, user } from "@/db/schema";
import { getExternalBusy } from "@/features/calendars/server/busy";
import { countCalendarsNeedingAttention, disconnectAccount, listConnections, setConflictCheck, syncCalendarList } from "@/features/calendars/server/connections";
import { decryptCredential, type IntegrationDeps, UNREADABLE_AFTER_MS } from "@/features/calendars/server/credentials";
import { createIntegrationDeps } from "@/features/calendars/server/deps";
import { calendarFromSignInOffer, connectCalendarFromSignIn, turnOnCalendarFromSignIn } from "@/features/calendars/server/sign-in";
import { OIDC_PROVIDER_ID } from "@/lib/auth/oidc";
import type { OidcSignIn } from "@/lib/auth/oidc-tokens";
import { createCipher } from "@/lib/crypto/encryption";
import { type Env, parseEnv } from "@/lib/env";
import { clearOidcDiscoveryCache, OIDC_CALDAV_PROVIDER_ID } from "@/lib/integrations/oidc-caldav";
import type { FetchLike, OAuthCredential } from "@/lib/integrations/types";
import type { EmailRequest } from "@/lib/jobs/queues";
import { logger } from "@/lib/logger";
import { createFakeCaldav } from "./fakes/caldav";
import { type IdpPerson, startFakeOidcProvider } from "./fakes/oidc-provider";
import { authRequest, resetDatabase, testAuth, testDatabase } from "./helpers";

/**
 * Calendars from the sign-in provider (INT-017): an OIDC sign-in (fake provider issuing rotating
 * refresh tokens) connects the person's calendars on the provider's CalDAV server (in-memory fake
 * that accepts only the provider's current access tokens as bearer tokens).
 */

const { db, close } = testDatabase();
const client = { clientId: "meetpad-test", clientSecret: "test-client-secret" };
const DAV_ORIGIN = "https://mail.example.test";
const HOUR = 3_600_000;

let idp: Awaited<ReturnType<typeof startFakeOidcProvider>>;
let env: Env;
let dav: ReturnType<typeof createFakeCaldav>;
let now: number;
let sent: EmailRequest[];
let pending: Promise<void>[];
/** Runs once before the next CalDAV request, e.g. to change things while a sign-in connects. */
let beforeDav: (() => Promise<void>) | undefined;

beforeAll(async () => {
  idp = await startFakeOidcProvider(client);
  env = parseEnv({
    DATABASE_URL: "postgres://x@localhost/x",
    APP_URL: "http://localhost:3000",
    AUTH_SECRET: "x".repeat(32),
    ENCRYPTION_KEY: Buffer.alloc(32, 5).toString("base64"),
    SMTP_HOST: "localhost",
    SMTP_FROM: "t@x.test",
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: client.clientId,
    OIDC_CLIENT_SECRET: client.clientSecret,
    OIDC_NAME: "Test ID",
    OIDC_SCOPES: "openid email profile offline_access calendars",
    OIDC_CALDAV_URL: `${DAV_ORIGIN}/dav/cal/`,
  });
});
afterAll(async () => {
  await idp.close();
  await close();
});

beforeEach(async () => {
  await resetDatabase(db);
  clearOidcDiscoveryCache();
  dav = createFakeCaldav({
    origin: DAV_ORIGIN,
    user: "ada",
    calendars: [
      { slug: "default", name: "Calendar" },
      { slug: "work", name: "Work", color: "#00aa00" },
    ],
    // Like a resource server: only the provider's current tokens, and only with the calendar scope.
    authorize: (header) => Boolean(header?.startsWith("Bearer ") && idp.isActive(header.slice(7), "calendars")),
  });
  idp.settings.unknownRefresh = { status: 400, body: { error: "invalid_grant" } };
  now = Date.now();
  sent = [];
  pending = [];
  beforeDav = undefined;
});

const cipher = () => createCipher({ current: env.ENCRYPTION_KEY });

/** The provider fetch: the IdP over real HTTP, the CalDAV server in memory. */
const providerFetch: FetchLike = async (url, init) => {
  if (!url.startsWith(DAV_ORIGIN)) return fetch(url, init);
  const hook = beforeDav;
  beforeDav = undefined;
  await hook?.();
  return dav.fetch(url, init);
};

function deps(): IntegrationDeps {
  const real = createIntegrationDeps({ db, env, cipher: cipher(), sendEmail: async (email) => void sent.push(email), appUrl: async () => env.APP_URL });
  return { ...real, fetchFor: () => providerFetch, now: () => now };
}

/** Like production (`after` in lib/auth/server.ts): the work starts after the sign-in returns. */
const onOidcSignIn = (signIn: OidcSignIn) => {
  pending.push(connectCalendarFromSignIn(deps(), signIn));
};
const settle = async () => {
  await Promise.all(pending.splice(0));
};

type Auth = ReturnType<typeof testAuth>["auth"];
const authWith = (oidc = env.oidc!, hook: (signIn: OidcSignIn) => void = onOidcSignIn) => testAuth(db, { oidc, onOidcSignIn: hook }).auth;

const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const setsSession = (res: Response) => res.headers.getSetCookie().some((c) => /session_token=[^;]+/.test(c));

async function signInWithOidc(auth: Auth, person: IdpPerson) {
  const start = await auth.handler(authRequest("/sign-in/social", { provider: OIDC_PROVIDER_ID, callbackURL: "/dashboard", errorCallbackURL: "/login" }));
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const res = await auth.handler(new Request(idp.login(url, person), { headers: { cookie: cookiesOf(start) } }));
  return { res, location: res.headers.get("location") };
}

const ada: IdpPerson = { sub: "idp-ada", email: "ada@example.com", email_verified: true, name: "Ada Lovelace" };

async function adaId() {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, "ada@example.com"));
  return row.id;
}

async function signInCredentials() {
  return db.select().from(credential).where(eq(credential.provider, OIDC_CALDAV_PROVIDER_ID));
}

const payloadOf = (row: typeof credential.$inferSelect) => decryptCredential(cipher(), row) as OAuthCredential;

describe("calendars from the sign-in provider (INT-017)", () => {
  it("connects the person's calendars at sign-in, with bearer tokens and the usual defaults", async () => {
    const auth = authWith();
    const { res, location } = await signInWithOidc(auth, ada);
    expect(location).toBe("/dashboard");
    expect(setsSession(res)).toBe(true);
    await settle();

    const [conn, ...others] = await listConnections(db, await adaId(), env);
    expect(others).toEqual([]);
    expect(conn).toMatchObject({ provider: OIDC_CALDAV_PROVIDER_ID, providerName: "Test ID calendar", viaSignIn: true, label: "ada@example.com", invalid: false });
    // CalDAV has no primary calendar: every calendar is checked, and one becomes the destination.
    expect(conn.calendars.map((c) => [c.name, c.readOnly, c.checkConflicts])).toEqual([
      ["Calendar", false, true],
      ["Work", false, true],
    ]);
    expect(conn.calendars.filter((c) => c.isDestination)).toHaveLength(1);

    const [row] = await signInCredentials();
    const payload = payloadOf(row);
    expect(payload).toMatchObject({ accessToken: expect.any(String), refreshToken: expect.any(String), scope: "openid email profile offline_access calendars" });
    expect(row.encryptedPayload).not.toContain(payload.refreshToken);
    expect(new Set(dav.requests.map((r) => r.authorization))).toEqual(new Set([`Bearer ${payload.accessToken}`]));
  });

  it("refreshes the tokens on the next sign-in without a second connection, keeping settings", async () => {
    const auth = authWith();
    await signInWithOidc(auth, ada);
    await settle();
    const [first] = await signInCredentials();
    const work = (await listConnections(db, await adaId()))[0].calendars.find((c) => c.name === "Work")!;
    await setConflictCheck(db, await adaId(), work.id, false);
    await db.update(credential).set({ invalidAt: new Date(), lastError: "x" });

    await signInWithOidc(auth, ada);
    await settle();
    const rows = await signInCredentials();
    expect(rows.map((r) => r.id)).toEqual([first.id]);
    expect(payloadOf(rows[0]).refreshToken).not.toBe(payloadOf(first).refreshToken);
    expect(rows[0]).toMatchObject({ invalidAt: null, lastError: null });
    const [conn] = await listConnections(db, await adaId());
    expect(conn.calendars.find((c) => c.name === "Work")?.checkConflicts).toBe(false);
    expect(conn.calendars).toHaveLength(2);
  });

  it("keeps a sign-in's tokens even when the CalDAV server is down then", async () => {
    const auth = authWith();
    await signInWithOidc(auth, ada);
    await settle();
    const [first] = await signInCredentials();
    dav.down = true;
    const { location } = await signInWithOidc(auth, ada);
    expect(location).toBe("/dashboard");
    await settle();
    const [after] = await signInCredentials();
    expect(payloadOf(after).accessToken).not.toBe(payloadOf(first).accessToken);
    dav.down = false;
    await syncCalendarList(deps(), after.id);
    expect(dav.requests.at(-1)?.authorization).toBe(`Bearer ${payloadOf(after).accessToken}`);
  });

  it("refreshes through the OIDC token endpoint, storing each rotated refresh token", async () => {
    await signInWithOidc(authWith(), ada);
    await settle();
    const [row] = await signInCredentials();
    const issued = payloadOf(row);
    const before = idp.stats.refresh;

    now = Date.now() + 2 * HOUR; // the access token has expired
    await syncCalendarList(deps(), row.id);
    const [refreshed] = await signInCredentials();
    const next = payloadOf(refreshed);
    expect(idp.stats.refresh).toBe(before + 1);
    expect(next.refreshToken).not.toBe(issued.refreshToken);
    expect(next.accessToken).not.toBe(issued.accessToken);
    expect(dav.requests.at(-1)?.authorization).toBe(`Bearer ${next.accessToken}`);

    // Presenting a superseded refresh token would delete the grant: the second refresh only works
    // because the rotated one was stored.
    now = Date.now() + 4 * HOUR;
    await syncCalendarList(deps(), row.id);
    expect(idp.stats.refresh).toBe(before + 2);
    expect((await signInCredentials())[0].invalidAt).toBeNull();
  });

  it("marks the connection invalid and emails once when the provider revokes it, and a sign-in reconnects it (INT-012)", async () => {
    const auth = authWith();
    await signInWithOidc(auth, ada);
    await settle();
    const [row] = await signInCredentials();
    idp.revokeAll();
    now = Date.now() + 2 * HOUR;
    await expect(syncCalendarList(deps(), row.id)).rejects.toMatchObject({ kind: "auth" });
    await expect(syncCalendarList(deps(), row.id)).rejects.toMatchObject({ kind: "auth" });
    const [invalid] = await signInCredentials();
    expect(invalid.invalidAt).not.toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: "ada@example.com",
      template: "integration-error",
      props: { provider: "Test ID calendar", account: "ada@example.com", signInWith: "Test ID", url: "http://localhost:3000/availability/calendars" },
    });

    now = Date.now();
    await signInWithOidc(auth, ada);
    await settle();
    const [reconnected] = await signInCredentials();
    expect(reconnected).toMatchObject({ id: row.id, invalidAt: null });
    await syncCalendarList(deps(), row.id);
  });

  it("stays removed across sign-ins until the person turns it back on", async () => {
    const auth = authWith();
    await signInWithOidc(auth, ada);
    await settle();
    const userId = await adaId();
    const [row] = await signInCredentials();
    expect(await calendarFromSignInOffer(db, env, userId)).toBeNull();

    await disconnectAccount(db, userId, row.id);
    await signInWithOidc(auth, ada);
    await settle();
    expect(await signInCredentials()).toEqual([]);
    expect(await calendarFromSignInOffer(db, env, userId)).toBe("off");

    await turnOnCalendarFromSignIn(db, userId);
    expect(await calendarFromSignInOffer(db, env, userId)).toBe("not_connected");
    await signInWithOidc(auth, ada);
    await settle();
    expect(await signInCredentials()).toHaveLength(1);
    expect(await calendarFromSignInOffer(db, env, userId)).toBeNull();
  });

  it("lets a removal that lands during a sign-in win", async () => {
    const auth = authWith();
    await signInWithOidc(auth, ada);
    await settle();
    const userId = await adaId();
    const [row] = await signInCredentials();
    await disconnectAccount(db, userId, row.id);
    await turnOnCalendarFromSignIn(db, userId);
    // Turned off again while the next sign-in is listing the calendars: it must not stay connected.
    beforeDav = async () => {
      await db.update(profileSettings).set({ calendarFromSignIn: false }).where(eq(profileSettings.userId, userId));
    };
    await signInWithOidc(auth, ada);
    await settle();
    expect(await signInCredentials()).toEqual([]);
    expect(await calendarFromSignInOffer(db, env, userId)).toBe("off");
  });

  it("never holds up or fails a sign-in", async () => {
    dav.down = true;
    const { res, location } = await signInWithOidc(authWith(), ada);
    expect(location).toBe("/dashboard");
    expect(setsSession(res)).toBe(true);
    await settle();
    expect(await signInCredentials()).toEqual([]);
    expect(await calendarFromSignInOffer(db, env, await adaId())).toBe("not_connected");

    const throwing = authWith(env.oidc!, () => {
      throw new Error("scheduler unavailable");
    });
    const second = await signInWithOidc(throwing, ada);
    expect(second.location).toBe("/dashboard");
    expect(setsSession(second.res)).toBe(true);
  });

  it("leaves Better Auth without tokens it could refresh", async () => {
    const auth = authWith();
    const { res } = await signInWithOidc(auth, ada);
    await settle();
    const [acct] = await db.select().from(account).where(eq(account.providerId, OIDC_PROVIDER_ID));
    expect(acct).toMatchObject({ accessToken: null, refreshToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null });

    const before = idp.stats.refresh;
    const call = (path: string) =>
      auth.handler(
        new Request(`http://localhost:3000/api/auth${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://localhost:3000", cookie: cookiesOf(res) },
          body: JSON.stringify({ accountId: acct.id }),
        }),
      );
    const refreshed = await call("/refresh-token");
    expect(refreshed.status).toBe(400);
    expect(await refreshed.json()).toMatchObject({ code: "REFRESH_TOKEN_NOT_FOUND" });
    await call("/get-access-token");
    expect(idp.stats.refresh).toBe(before);
    // The credential's copy is still the only live one.
    const [row] = await signInCredentials();
    now = Date.now() + 2 * HOUR;
    await syncCalendarList(deps(), row.id);
    expect((await signInCredentials())[0].invalidAt).toBeNull();
  });

  it("changes nothing without OIDC_CALDAV_URL", async () => {
    const calls: OidcSignIn[] = [];
    const { caldavUrl: _off, ...withoutCalendars } = env.oidc!;
    const auth = authWith(withoutCalendars, (signIn) => void calls.push(signIn));
    const { location } = await signInWithOidc(auth, ada);
    expect(location).toBe("/dashboard");
    expect(calls).toEqual([]);
    expect(await signInCredentials()).toEqual([]);
    // Better Auth keeps storing the sign-in's tokens (encrypted) as before.
    const [acct] = await db.select().from(account).where(and(eq(account.providerId, OIDC_PROVIDER_ID)));
    expect(acct.accessToken).toEqual(expect.any(String));
    expect(acct.refreshToken).toEqual(expect.any(String));
    const offEnv = { ...env, oidc: withoutCalendars };
    expect(await calendarFromSignInOffer(db, offEnv, await adaId())).toBeNull();
    await connectCalendarFromSignIn({ ...deps(), env: offEnv }, { userId: await adaId(), tokens: { accessToken: "a", expiresAt: now + HOUR } });
    expect(await signInCredentials()).toEqual([]);
  });
});

describe("a calendar that cannot be read (INT-012)", () => {
  const MIN = 60_000;
  const busyNow = async () => getExternalBusy(deps(), { userId: await adaId(), window: { start: now, end: now + 24 * HOUR }, timeZone: "UTC" });
  const connected = async () => {
    await signInWithOidc(authWith(), ada);
    await settle();
    return (await signInCredentials())[0];
  };

  it("asks to reconnect when the provider refuses the refresh token with invalid_request, and keeps the host bookable", async () => {
    const row = await connected();
    // A provider that cannot read the token it is shown (one issued before a move to another
    // sign-in server, say) answers invalid_request, not invalid_grant.
    idp.revokeAll();
    idp.settings.unknownRefresh = { status: 400, body: { error: "invalid_request", error_description: "Errors.User.RefreshToken.Invalid" } };
    const warn = vi.spyOn(logger, "warn");
    now = Date.now() + 2 * HOUR; // the access token has expired

    try {
      expect(await busyNow()).toEqual({ busy: [], degraded: true });
      const [marked] = await signInCredentials();
      expect(marked.invalidAt).not.toBeNull();
      expect(marked.lastError).toContain("invalid_request");
      expect(sent.map((e) => e.template)).toEqual(["integration-error"]);
      expect(await countCalendarsNeedingAttention(db, await adaId(), now)).toBe(1);
      // The log says what the provider answered, and never carries a token.
      const failed = warn.mock.calls.find(([event]) => event === "calendar.busy_fetch_failed");
      expect(failed?.[1]).toMatchObject({ kind: "auth", status: 400, providerError: "invalid_request" });
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain(payloadOf(row).refreshToken!);
      expect(logged).not.toContain(payloadOf(row).accessToken);
    } finally {
      warn.mockRestore();
    }
  });

  it("never asks everyone to reconnect for a fault on this server's side (a wrong client secret)", async () => {
    await connected();
    const wrong = { ...env, oidc: { ...env.oidc!, clientSecret: "not-the-secret" } };
    now = Date.now() + 2 * HOUR;
    const userId = await adaId();
    const result = await getExternalBusy({ ...deps(), env: wrong }, { userId, window: { start: now, end: now + 24 * HOUR }, timeZone: "UTC" });
    const [row] = await signInCredentials();
    expect(row.invalidAt).toBeNull();
    expect(sent).toEqual([]);
    expect(row.unreadableSince).toEqual(new Date(now));
    // Nothing known: the day stays blocked, and says why.
    expect(result.busy.toSorted((a, b) => a.ref.localeCompare(b.ref))).toEqual([
      { start: now, end: now + 24 * HOUR, ref: "Calendar", unreadable: true },
      { start: now, end: now + 24 * HOUR, ref: "Work", unreadable: true },
    ]);
  });

  it("tells the owner once a calendar has failed every read for a while, and clears when a read works", async () => {
    const row = await connected();
    const userId = await adaId();
    const start = now;
    dav.down = true;

    // A short outage raises nothing yet: the times stay blocked, nobody is told.
    await busyNow();
    expect((await signInCredentials())[0].unreadableSince).toEqual(new Date(start));
    now = start + UNREADABLE_AFTER_MS - MIN;
    await busyNow();
    expect(await countCalendarsNeedingAttention(db, userId, now)).toBe(0);
    expect((await listConnections(db, userId, env, now))[0]).toMatchObject({ invalid: false, unreadable: false });
    expect(sent).toEqual([]);

    // Past the grace period: the count, the Calendars row and one email.
    now = start + UNREADABLE_AFTER_MS + MIN;
    await busyNow();
    now += 10 * MIN;
    await busyNow();
    expect(await countCalendarsNeedingAttention(db, userId, now)).toBe(1);
    expect((await listConnections(db, userId, env, now))[0]).toMatchObject({ invalid: false, unreadable: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: "ada@example.com",
      template: "calendar-unreadable",
      props: { provider: "Test ID calendar", account: "ada@example.com", url: "http://localhost:3000/availability/calendars" },
    });

    // One read that works ends it.
    dav.down = false;
    now += 10 * MIN;
    await busyNow();
    const [cleared] = await signInCredentials();
    expect(cleared).toMatchObject({ id: row.id, unreadableSince: null, unreadableToldAt: null });
    expect(await countCalendarsNeedingAttention(db, userId, now)).toBe(0);

    // A new outage is a new one: told again once it lasts.
    dav.down = true;
    now += 10 * MIN;
    await busyNow();
    now += UNREADABLE_AFTER_MS + MIN;
    await busyNow();
    expect(sent).toHaveLength(2);
  });

  it("stops counting a calendar nobody checks for conflicts any more, and a reconnect starts afresh", async () => {
    const row = await connected();
    const userId = await adaId();
    dav.down = true;
    await busyNow();
    now += UNREADABLE_AFTER_MS + 60_000;
    await busyNow();
    expect(await countCalendarsNeedingAttention(db, userId, now)).toBe(1);

    // Following the banner's advice: none of its calendars is checked for conflicts now.
    const [conn] = await listConnections(db, userId, env, now);
    for (const cal of conn.calendars) await setConflictCheck(db, userId, cal.id, false);
    expect(await countCalendarsNeedingAttention(db, userId, now)).toBe(0);
    expect((await listConnections(db, userId, env, now))[0]).toMatchObject({ unreadable: false });

    // Checked again while still down: shown again at once, it never worked meanwhile.
    await setConflictCheck(db, userId, conn.calendars[0].id, true);
    expect(await countCalendarsNeedingAttention(db, userId, now)).toBe(1);

    // Signing in again reconnects it: nothing left of the old run.
    await signInWithOidc(authWith(), ada);
    await settle();
    const [reconnected] = await signInCredentials();
    expect(reconnected).toMatchObject({ id: row.id, invalidAt: null, unreadableSince: null, unreadableToldAt: null });
    expect(await countCalendarsNeedingAttention(db, userId, now)).toBe(0);
  });

  it("tells the owner only once when two reads fail at the same moment", async () => {
    await connected();
    dav.down = true;
    await busyNow();
    now += UNREADABLE_AFTER_MS + 60_000;
    await Promise.all([busyNow(), busyNow(), busyNow()]);
    expect(sent.filter((e) => e.template === "calendar-unreadable")).toHaveLength(1);
  });
});
