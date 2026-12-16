import { generateKeyPairSync } from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { account, auditEvent, connectedCalendar, credential, delegationCredential, destinationCalendar, user } from "@/db/schema";
import { ConnectionError, connectAccount, disconnectAccount, listConnections, setConflictCheck } from "@/features/calendars/server/connections";
import { DELEGATION_TURNED_OFF, type IntegrationDeps, withCredential } from "@/features/calendars/server/credentials";
import { needsProvisioning, provisionPerson } from "@/features/delegation/server/provision";
import {
  addDelegation,
  checkDelegation,
  type DelegationActor,
  type DelegationDeps,
  DelegationError,
  type DelegationJob,
  listDelegations,
  removeDelegation,
  updateDelegation,
} from "@/features/delegation/server/service";
import { createDelegationProvisionHandler } from "@/jobs/delegation-provision";
import { createCipher } from "@/lib/crypto/encryption";
import { parseEnv } from "@/lib/env";
import { DELEGATION_ERRORS, DelegatedTokenCache } from "@/lib/integrations/delegation";
import { getProvider } from "@/lib/integrations/registry";
import { createFakeTenant, createFakeWorkspace } from "./fakes/delegation";
import { authRequest, clearAuditLog, resetDatabase, testAuth, testDatabase } from "./helpers";

/** Delegation credentials (INT-020): admin-only service, provisioning, turning off and removing. */

const { db, close } = testDatabase();
afterAll(close);

const env = parseEnv({
  DATABASE_URL: "postgres://x@localhost/x",
  APP_URL: "https://cal.example.com",
  AUTH_SECRET: "x".repeat(32),
  ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
  SMTP_HOST: "localhost",
  SMTP_FROM: "t@x.test",
});
const cipher = createCipher({ current: env.ENCRYPTION_KEY });
const NOW = Date.parse("2026-10-01T08:00:00Z");

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const SERVICE_ACCOUNT = "meetpad@example-project.iam.gserviceaccount.com";
const keyFile = JSON.stringify({ type: "service_account", project_id: "example-project", private_key_id: "k1", private_key: PEM, client_email: SERVICE_ACCOUNT, client_id: "1234" });
const APP = { tenantId: "11111111-2222-3333-4444-555555555555", clientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", clientSecret: "app-secret-value" };

const ADMIN: DelegationActor = { id: "root", role: "admin", name: "Root", email: "root@example.com", ip: "203.0.113.5", userAgent: "test" };
const MEMBER: DelegationActor = { id: "ada", role: "user", name: "Ada", email: "ada@example.com" };

const primary = (email: string, name: string) => ({ id: email, summary: name, accessRole: "owner", primary: true });
let workspace: ReturnType<typeof createFakeWorkspace>;
let tenant: ReturnType<typeof createFakeTenant>;
let tokens: DelegatedTokenCache;
let now = NOW;
let invalidNotices: string[] = [];
let jobs: DelegationJob[] = [];

function integrations(): IntegrationDeps {
  return {
    db,
    env,
    cipher,
    fetchFor: (p) => (p.id === "microsoft" ? tenant.fetch : workspace.fetch),
    now: () => now,
    delegatedTokens: tokens,
    onCredentialInvalid: async ({ label }) => {
      invalidNotices.push(label);
    },
  };
}

const deps = (): DelegationDeps => ({ integrations: integrations(), enqueue: async (job) => void jobs.push(job) });

let signedIn: { id: string; role: string; name: string; email: string } | null = null;
vi.mock("@/lib/auth/session", () => ({ requireAdminAction: async () => signedIn }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }) }));
vi.mock("@/features/delegation/server/runtime", () => ({ delegationDeps: () => deps() }));

/** Runs queued provisioning jobs (and the ones they queue) like the worker would. */
async function runJobs(): Promise<void> {
  const handler = createDelegationProvisionHandler({ integrations: integrations(), enqueuePerson: async (userId) => void jobs.push({ userId }) });
  let n = 0;
  while (jobs.length) {
    const data = jobs.shift()!;
    await handler([{ id: `job${++n}`, data }]);
  }
}

const addGoogle = () => addDelegation(deps(), ADMIN, { provider: "google", domain: "Example.com", keyJson: keyFile });

const delegatedOf = (userId: string) =>
  db.select().from(credential).where(and(eq(credential.userId, userId), isNotNull(credential.delegationCredentialId)));

async function calendarsOf(userId: string) {
  const [conn] = (await listConnections(db, userId)).filter((c) => c.delegated);
  return conn?.calendars.map((c) => [c.name, c.checkConflicts, c.isDestination]);
}

const destinationOf = async (userId: string) => (await db.select().from(destinationCalendar).where(eq(destinationCalendar.userId, userId)))[0]?.connectedCalendarId ?? null;
const auditRows = () => db.select().from(auditEvent).where(eq(auditEvent.targetType, "delegation"));

beforeEach(async () => {
  await resetDatabase(db);
  await clearAuditLog(db);
  now = NOW;
  jobs = [];
  invalidNotices = [];
  tokens = new DelegatedTokenCache();
  workspace = createFakeWorkspace(publicKey, {
    "root@example.com": [primary("root@example.com", "Root")],
    "ada@example.com": [primary("ada@example.com", "Ada"), { id: "holidays", summary: "Holidays", accessRole: "reader" }],
    "bob@example.com": [primary("bob@example.com", "Bob")],
    "dan@example.com": [primary("dan@example.com", "Dan")],
  });
  tenant = createFakeTenant(APP, { "ada@example.com": [{ id: "m-ada", name: "Calendar", isDefaultCalendar: true }], "root@example.com": [{ id: "m-root", name: "Calendar", isDefaultCalendar: true }] });
  await db.insert(user).values([
    { id: "root", name: "Root", email: "root@example.com", role: "admin", emailVerified: true },
    { id: "ada", name: "Ada", email: "ada@example.com", emailVerified: true },
    { id: "bob", name: "Bob", email: "Bob@Example.com", emailVerified: true },
    { id: "carol", name: "Carol", email: "carol@other.test", emailVerified: true },
    { id: "dan", name: "Dan", email: "dan@example.com", emailVerified: true },
    { id: "eve", name: "Eve", email: "eve@example.com", emailVerified: true },
  ]);
  // Dan connected his Google account himself; Bob writes bookings to his own CalDAV calendar.
  await db.insert(credential).values([
    { id: "dan-own", userId: "dan", provider: "google", label: "Dan@example.com", encryptedPayload: cipher.encrypt(JSON.stringify({ accessToken: "tok:dan@example.com", expiresAt: NOW + 3_600_000 }), "dan-own") },
    { id: "bob-dav", userId: "bob", provider: "caldav", label: "bob@dav.example.net", encryptedPayload: cipher.encrypt("{}", "bob-dav") },
  ]);
  await db.insert(connectedCalendar).values({ id: "bob-dav-cal", credentialId: "bob-dav", userId: "bob", externalId: "/bob/", name: "Personal", checkConflicts: true });
  await db.insert(destinationCalendar).values({ userId: "bob", connectedCalendarId: "bob-dav-cal" });
});

describe("authorization (INT-020)", () => {
  it("a member can't list, add, change, check or remove delegations", async () => {
    const id = await addGoogle();
    await clearAuditLog(db);
    const forbidden = { code: "FORBIDDEN" };
    await expect(listDelegations(db, MEMBER)).rejects.toMatchObject(forbidden);
    await expect(addDelegation(deps(), MEMBER, { provider: "google", domain: "other.test", keyJson: keyFile })).rejects.toMatchObject(forbidden);
    await expect(updateDelegation(deps(), MEMBER, id, { enabled: false })).rejects.toMatchObject(forbidden);
    await expect(updateDelegation(deps(), MEMBER, id, { key: { provider: "google", keyJson: keyFile } })).rejects.toMatchObject(forbidden);
    await expect(checkDelegation(deps(), MEMBER, id, { email: "ada@example.com" })).rejects.toMatchObject(forbidden);
    await expect(removeDelegation(deps(), MEMBER, id)).rejects.toMatchObject(forbidden);
    const rows = await db.select().from(delegationCredential);
    expect(rows.map((r) => [r.domain, r.enabled, r.lastCheckedAt])).toEqual([["example.com", true, null]]);
    expect(await auditRows()).toEqual([]);
  });
});

describe("adding a delegation", () => {
  it("seals the key with the row id, shows only the client label, audits without secrets and queues provisioning", async () => {
    const id = await addGoogle();
    const [row] = await db.select().from(delegationCredential).where(eq(delegationCredential.id, id));
    expect(row).toMatchObject({ provider: "google", domain: "example.com", clientLabel: SERVICE_ACCOUNT, enabled: true, createdBy: "root" });
    expect(row.encryptedPayload).toMatch(/^v1:/);
    expect(row.encryptedPayload).not.toContain("PRIVATE KEY");
    expect(JSON.parse(cipher.decrypt(row.encryptedPayload, id))).toEqual({ clientEmail: SERVICE_ACCOUNT, privateKey: PEM, privateKeyId: "k1" });
    expect(() => cipher.decrypt(row.encryptedPayload, "another-row")).toThrow();

    const listed = await listDelegations(db, ADMIN);
    expect(listed).toEqual([expect.objectContaining({ id, provider: "google", domain: "example.com", clientLabel: SERVICE_ACCOUNT, people: 0, failing: 0 })]);
    expect(JSON.stringify(listed)).not.toMatch(/PRIVATE KEY|encryptedPayload/);

    const [event] = await auditRows();
    expect(event).toMatchObject({ action: "delegation.added", actorId: "root", actorLabel: "Root <root@example.com>", targetId: id, ip: "203.0.113.5", data: { provider: "google", domain: "example.com", clientLabel: SERVICE_ACCOUNT } });
    expect(JSON.stringify(event.data)).not.toContain("PRIVATE");
    expect(jobs).toEqual([{ delegationId: id }]);
  });

  it("refuses a second delegation for the same provider and domain, and a file that is not a key", async () => {
    await addGoogle();
    await expect(addGoogle()).rejects.toMatchObject({ code: "DUPLICATE" });
    await expect(addDelegation(deps(), ADMIN, { provider: "google", domain: "other.test", keyJson: '{"type":"authorized_user"}' })).rejects.toMatchObject({
      code: "INVALID_KEY",
      reason: DELEGATION_ERRORS.notAKeyFile,
    });
    await expect(addDelegation(deps(), ADMIN, { provider: "microsoft", domain: "not a domain", ...APP })).rejects.toThrow();
    expect(await db.$count(delegationCredential)).toBe(1);
  });
});

describe("provisioning (INT-020)", () => {
  it("connects everyone in the domain with the primary calendar checked and as destination, once", async () => {
    const id = await addGoogle();
    await runJobs();

    const [ada] = await delegatedOf("ada");
    expect(ada).toMatchObject({ provider: "google", label: "ada@example.com", delegationCredentialId: id, invalidAt: null });
    expect(JSON.parse(cipher.decrypt(ada.encryptedPayload, ada.id))).toEqual({ delegated: true });
    expect(await calendarsOf("ada")).toEqual([
      ["Ada", true, true],
      ["Holidays", false, false],
    ]);
    // Bob's own destination stays; his work calendar is checked for conflicts.
    expect(await calendarsOf("bob")).toEqual([["Bob", true, false]]);
    expect(await destinationOf("bob")).toBe("bob-dav-cal");
    // Another domain: nothing. Dan's own connection of the same account wins.
    expect(await db.select().from(credential).where(eq(credential.userId, "carol"))).toEqual([]);
    expect((await db.select().from(credential).where(eq(credential.userId, "dan"))).map((c) => c.id)).toEqual(["dan-own"]);
    // Eve is not in the Workspace: her connection is marked, she is not emailed, the delegation is fine.
    const [eve] = await delegatedOf("eve");
    expect(eve).toMatchObject({ lastError: DELEGATION_ERRORS.googleUnknownPerson });
    expect(eve.invalidAt).not.toBeNull();
    expect(invalidNotices).toEqual([]);
    expect((await db.select().from(delegationCredential))[0].lastError).toBeNull();
    expect((await listDelegations(db, ADMIN))[0]).toMatchObject({ people: 4, failing: 1 });

    // Again: nothing new, nothing lost.
    const before = (await db.select({ id: credential.id }).from(credential)).map((r) => r.id).sort();
    await updateDelegation(deps(), ADMIN, id, { key: { provider: "google", keyJson: keyFile } });
    await runJobs();
    expect((await db.select({ id: credential.id }).from(credential)).map((r) => r.id).sort()).toEqual(before);
    expect(await calendarsOf("ada")).toEqual([
      ["Ada", true, true],
      ["Holidays", false, false],
    ]);
  });

  it("connects only addresses MeetPad can take as proven, and drops a connection once it can't", async () => {
    // Fay's address was never verified; Gus signed up through Microsoft, which vouches for any address its tenant sets.
    await db.insert(user).values([
      { id: "fay", name: "Fay", email: "fay@example.com", emailVerified: false },
      { id: "gus", name: "Gus", email: "gus@example.com", emailVerified: true },
    ]);
    await db.insert(account).values({ id: "gus-ms", userId: "gus", accountId: "ms-sub-gus", providerId: "microsoft" });
    await addGoogle();
    await runJobs();
    expect(await delegatedOf("fay")).toEqual([]);
    expect(await delegatedOf("gus")).toEqual([]);
    expect(await delegatedOf("ada")).toHaveLength(1);

    // A password proves it (signing up needed MeetPad's link): Gus is connected.
    await db.insert(account).values({ id: "gus-pw", userId: "gus", accountId: "gus", providerId: "credential" });
    expect(await needsProvisioning(db, "gus")).toBe(true);
    await provisionPerson(integrations(), "gus");
    expect(await delegatedOf("gus")).toHaveLength(1);

    // Disabled: the connection goes.
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "ada"));
    expect(await needsProvisioning(db, "ada")).toBe(true);
    await provisionPerson(integrations(), "ada");
    expect(await delegatedOf("ada")).toEqual([]);
  });

  it("reads and writes with the person's own delegated token, minted once and cached", async () => {
    await addGoogle();
    await runJobs();
    const [ada] = await delegatedOf("ada");
    const minted = workspace.stats.tokens;
    const created = await withCredential(integrations(), ada.id, (ctx, provider) =>
      provider.calendar!.createEvent!(ctx, "ada@example.com", {
        uid: "b1",
        title: "Intro",
        description: "",
        start: NOW,
        end: NOW + 1_800_000,
        timeZone: "UTC",
        organizer: { name: "Ada", email: "ada@example.com" },
        attendees: [],
      }),
    );
    expect(created.externalId).toBe("ev1");
    await withCredential(integrations(), ada.id, (ctx, provider) => provider.calendar!.getBusy(ctx, ["ada@example.com"], { start: NOW, end: NOW + 86_400_000, timeZone: "UTC" }));
    expect(workspace.stats.tokens).toBe(minted); // the token from provisioning is reused
    expect(workspace.authorizations.at(-1)).toBe("Bearer tok:ada@example.com");
    // Shortly before it expires a new one is minted.
    now = NOW + 3_590_000;
    await withCredential(integrations(), ada.id, (ctx, provider) => provider.calendar!.listCalendars(ctx));
    expect(workspace.stats.tokens).toBe(minted + 1);
  });

  it("a person who connects the same account themselves makes it their own", async () => {
    await addGoogle();
    await runJobs();
    const [ada] = await delegatedOf("ada");
    await connectAccount(integrations(), { userId: "ada", provider: getProvider("google"), label: "ada@example.com", payload: { accessToken: "tok:ada@example.com", expiresAt: NOW + 3_600_000 } });
    const rows = await db.select().from(credential).where(eq(credential.userId, "ada"));
    expect(rows.map((r) => [r.id, r.delegationCredentialId])).toEqual([[ada.id, null]]);
    await runJobs();
    jobs.push({ userId: "ada" });
    await runJobs();
    expect(await delegatedOf("ada")).toEqual([]);
  });

  it("a changed address moves the connection; a provider outage is retried", async () => {
    await addGoogle();
    await runJobs();
    await db.update(user).set({ email: "ada@other.test" }).where(eq(user.id, "ada"));
    expect(await needsProvisioning(db, "ada")).toBe(true);
    expect(await provisionPerson(integrations(), "ada")).toMatchObject({ removed: 1, connected: [] });
    expect(await needsProvisioning(db, "ada")).toBe(false);
    expect(await destinationOf("ada")).toBeNull();

    await db.update(user).set({ email: "ada@example.com" }).where(eq(user.id, "ada"));
    expect(await needsProvisioning(db, "ada")).toBe(true);
    workspace.goDown();
    tokens = new DelegatedTokenCache();
    await expect(provisionPerson(integrations(), "ada")).rejects.toMatchObject({ kind: "transient" });
    workspace.goDown(false);
    expect((await provisionPerson(integrations(), "ada")).connected).toHaveLength(1);
    expect(await needsProvisioning(db, "ada")).toBe(false);
  });

  it("a sign-up reports the new account, which then needs provisioning", async () => {
    await addGoogle();
    const changed: string[] = [];
    const { auth } = testAuth(db, { onUserChanged: (id) => changed.push(id) });
    const res = await auth.handler(authRequest("/sign-up/email", { email: "fay@example.com", password: "correct-horse-battery", name: "Fay" }));
    expect(res.status).toBe(200);
    const [fay] = await db.select().from(user).where(eq(user.email, "fay@example.com"));
    expect(changed).toContain(fay.id);
    // Not until Fay proves her address with MeetPad's link.
    expect(await needsProvisioning(db, fay.id)).toBe(false);
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, fay.id));
    expect(await needsProvisioning(db, fay.id)).toBe(true);
    expect(await needsProvisioning(db, "carol")).toBe(false);
  });
});

describe("turning off, on, and removing (INT-020)", () => {
  it("off: connections stop being used but keep the person's choices; on: everyone is checked again", async () => {
    const id = await addGoogle();
    await runJobs();
    const [ada] = await delegatedOf("ada");
    const holidays = (await listConnections(db, "ada")).find((c) => c.delegated)!.calendars.find((c) => c.name === "Holidays")!;
    await setConflictCheck(db, "ada", holidays.id, true);
    await clearAuditLog(db);

    await updateDelegation(deps(), ADMIN, id, { enabled: false });
    const [off] = await delegatedOf("ada");
    expect(off.lastError).toBe(DELEGATION_TURNED_OFF);
    expect(off.invalidAt).not.toBeNull();
    expect(await calendarsOf("ada")).toEqual([
      ["Ada", true, true],
      ["Holidays", true, false],
    ]);
    const minted = workspace.stats.tokens;
    await expect(withCredential(integrations(), ada.id, (ctx, p) => p.calendar!.listCalendars(ctx))).rejects.toMatchObject({ kind: "auth" });
    expect(workspace.stats.tokens).toBe(minted);
    expect(await needsProvisioning(db, "ada")).toBe(false);
    expect((await auditRows()).map((e) => [e.action, e.data])).toEqual([["delegation.updated", { enabled: false }]]);
    expect(jobs).toEqual([]);

    await updateDelegation(deps(), ADMIN, id, { enabled: true });
    expect((await delegatedOf("ada"))[0].invalidAt).toBeNull();
    expect(jobs).toEqual([{ delegationId: id }]);
    await runJobs();
    expect(await calendarsOf("ada")).toEqual([
      ["Ada", true, true],
      ["Holidays", true, false],
    ]);
    expect((await delegatedOf("eve"))[0].invalidAt).not.toBeNull(); // still not in the Workspace
  });

  it("a failure of the delegation itself is kept on it; a passing check clears it", async () => {
    const id = await addGoogle();
    await runJobs();
    const [bob] = await delegatedOf("bob");
    workspace.revokeDelegation();
    tokens = new DelegatedTokenCache();
    await expect(withCredential(integrations(), bob.id, (ctx, p) => p.calendar!.listCalendars(ctx))).rejects.toMatchObject({ kind: "auth", target: "delegation" });
    expect((await db.select().from(delegationCredential))[0].lastError).toBe(DELEGATION_ERRORS.googleUnauthorized);
    expect((await delegatedOf("bob"))[0].invalidAt).not.toBeNull();
    expect(invalidNotices).toEqual([]);

    expect(await checkDelegation(deps(), ADMIN, id, { email: "bob@example.com" })).toEqual({ ok: false, message: DELEGATION_ERRORS.googleUnauthorized });
    workspace.restoreDelegation();
    now = NOW + 60_000;
    const result = await checkDelegation(deps(), ADMIN, id, { email: "Bob@Example.com" });
    expect(result).toEqual({ ok: true, calendars: 1 });
    const [row] = await db.select().from(delegationCredential);
    expect(row).toMatchObject({ lastError: null, lastCheckedAt: new Date(NOW + 60_000) });
    expect((await delegatedOf("bob"))[0].invalidAt).toBeNull();
    expect(jobs).toContainEqual({ delegationId: id });
  });

  it("check: an address in the domain only; a failure is kept on the delegation", async () => {
    const id = await addGoogle();
    await expect(checkDelegation(deps(), ADMIN, id, { email: "carol@other.test" })).rejects.toMatchObject({ code: "WRONG_DOMAIN" });
    const failed = await checkDelegation(deps(), ADMIN, id, { email: "eve@example.com" });
    expect(failed).toEqual({ ok: false, message: DELEGATION_ERRORS.googleUnknownPerson });
    expect((await db.select().from(delegationCredential))[0]).toMatchObject({ lastError: DELEGATION_ERRORS.googleUnknownPerson, lastCheckedAt: new Date(NOW) });
    expect(await checkDelegation(deps(), ADMIN, id, { email: "ada@example.com" })).toEqual({ ok: true, calendars: 2 });
    await expect(checkDelegation(deps(), ADMIN, "nope", { email: "ada@example.com" })).rejects.toBeInstanceOf(DelegationError);
  });

  it("removing deletes the delegated connections and their calendars, never a person's own", async () => {
    const id = await addGoogle();
    await runJobs();
    await clearAuditLog(db);
    await removeDelegation(deps(), ADMIN, id);
    expect(await db.select().from(credential).where(isNotNull(credential.delegationCredentialId))).toEqual([]);
    expect((await db.select({ id: credential.id }).from(credential)).map((r) => r.id).sort()).toEqual(["bob-dav", "dan-own"]);
    expect(await db.select().from(connectedCalendar).where(eq(connectedCalendar.userId, "ada"))).toEqual([]);
    expect(await destinationOf("ada")).toBeNull();
    expect(await destinationOf("bob")).toBe("bob-dav-cal");
    const [event] = await auditRows();
    expect(event).toMatchObject({ action: "delegation.removed", targetId: id, data: { provider: "google", domain: "example.com", clientLabel: SERVICE_ACCOUNT, people: 4 } });
    await expect(removeDelegation(deps(), ADMIN, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("people choose a delegated connection's calendars but can't disconnect it", async () => {
    await addGoogle();
    await runJobs();
    const [ada] = await delegatedOf("ada");
    await expect(disconnectAccount(db, "ada", ada.id)).rejects.toEqual(new ConnectionError("DELEGATED"));
    await expect(disconnectAccount(db, "bob", ada.id)).rejects.toEqual(new ConnectionError("NOT_FOUND"));
    const holidays = (await listConnections(db, "ada"))[0].calendars.find((c) => c.name === "Holidays")!;
    await setConflictCheck(db, "ada", holidays.id, true);
    expect(await calendarsOf("ada")).toEqual([
      ["Ada", true, true],
      ["Holidays", true, false],
    ]);
    expect((await listConnections(db, "ada"))[0]).toMatchObject({ delegated: true, provider: "google", label: "ada@example.com" });
  });
});

describe("Microsoft 365 app-only access (INT-020)", () => {
  const addMicrosoft = (secret = APP.clientSecret) => addDelegation(deps(), ADMIN, { provider: "microsoft", domain: "example.com", ...APP, clientSecret: secret });

  it("connects mailboxes in the tenant through /users/{email} with one app token", async () => {
    const id = await addMicrosoft();
    expect((await db.select().from(delegationCredential))[0]).toMatchObject({ clientLabel: APP.clientId });
    expect(cipher.decrypt((await db.select().from(delegationCredential))[0].encryptedPayload, id)).toContain(APP.clientSecret);
    await runJobs();
    expect(await calendarsOf("ada")).toEqual([["Calendar", true, true]]);
    expect(tenant.paths).toContain("GET /v1.0/users/ada@example.com/calendars");
    expect(tenant.stats.tokens).toBe(1);
    const [bob] = await delegatedOf("bob");
    expect(bob).toMatchObject({ provider: "microsoft", lastError: DELEGATION_ERRORS.microsoftNoMailbox });
    // Dan's own connection is Google: his Microsoft mailbox is not in the tenant either.
    expect((await db.select().from(delegationCredential))[0].lastError).toBeNull();
  });

  it("missing admin consent and a wrong secret are the delegation's errors", async () => {
    const id = await addMicrosoft("wrong");
    expect(await checkDelegation(deps(), ADMIN, id, { email: "ada@example.com" })).toEqual({ ok: false, message: DELEGATION_ERRORS.microsoftRejected });
    await updateDelegation(deps(), ADMIN, id, { key: { provider: "microsoft", ...APP } });
    tenant.withdrawConsent();
    expect(await checkDelegation(deps(), ADMIN, id, { email: "ada@example.com" })).toEqual({ ok: false, message: DELEGATION_ERRORS.microsoftForbidden });
    await expect(updateDelegation(deps(), ADMIN, id, { key: { provider: "google", keyJson: keyFile } })).rejects.toMatchObject({ code: "WRONG_PROVIDER" });
  });
});

describe("server actions (INT-020)", () => {
  const form = (payload: unknown) => {
    const data = new FormData();
    data.set("payload", JSON.stringify(payload));
    return data;
  };

  it("refuse a member and anyone signed out; an admin adds a delegation", async () => {
    const { addDelegationAction, removeDelegationAction, updateDelegationAction } = await import("@/features/delegation/server/actions");
    const input = { provider: "microsoft", domain: "example.com", ...APP };
    signedIn = null; // requireAdminAction answers null for members too
    expect(await addDelegationAction({ status: "idle" }, form(input))).toMatchObject({ status: "error", message: "Only instance administrators can change these settings." });
    expect(await db.$count(delegationCredential)).toBe(0);

    signedIn = { id: "root", role: "admin", name: "Root", email: "root@example.com" };
    const added = await addDelegationAction({ status: "idle" }, form(input));
    expect(added).toMatchObject({ status: "success" });
    expect(JSON.stringify(added)).not.toContain(APP.clientSecret);
    expect((await auditRows())[0]).toMatchObject({ action: "delegation.added", userAgent: "vitest" });
    expect(await addDelegationAction({ status: "idle" }, form(input))).toMatchObject({ fieldErrors: { domain: "This domain already has a delegation for this provider." } });

    signedIn = null;
    expect(await updateDelegationAction(added.delegationId!, { status: "idle" }, form({ enabled: false }))).toMatchObject({ status: "error" });
    expect(await removeDelegationAction(added.delegationId!)).toMatchObject({ status: "error" });
    expect((await db.select().from(delegationCredential))[0].enabled).toBe(true);

    signedIn = { id: "root", role: "admin", name: "Root", email: "root@example.com" };
    expect(await updateDelegationAction(added.delegationId!, { status: "idle" }, form({ enabled: false }))).toMatchObject({ status: "success" });
    expect((await db.select().from(delegationCredential))[0].enabled).toBe(false);
  });
});
