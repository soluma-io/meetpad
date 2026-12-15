import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { app as appTable, auditEvent, instanceInvitation, organization, organizationDomain, organizationSettings, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { addMember } from "@/features/admin-users/server/add-member";
import { createAppWithSecretFile, parseScopeList, scopesOfApp } from "@/features/apps/server/operator";
import { installApp } from "@/features/apps/server/service";
import { organizationIdFor } from "@/features/platform/server/organizations";
import { authenticate, resetApiRates } from "@/lib/api/auth";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { type EmailJobPayload, openEmail, type QueueKey } from "@/lib/jobs/queues";
import { clearAuditLog, resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * The operator's commands for a new business's Meet (cli create-app, cli add-member): the app the
 * webmail signs in with, made for one organization with its secret in a 0600 file and never on
 * stdout, and a member added as an active, verified account. They connect as the owner, as the
 * CLI does; the app's secret is then checked on each organization's host through the app role.
 */

const RW = "runwild";
const OTHER = "acme";
const NOW = Date.UTC(2027, 0, 4, 9);
const MAIL_SCOPES = ["profile:read", "event_types:read", "links:write", "bookings:read", "bookings:write", "meetings:write"];

let owner: ReturnType<typeof testDatabase>;
/** The owner under `runAsTenant`, as `cli` connects. */
let cliDb: { db: Database; close: () => Promise<void> };
/** The app role under row-level security, as a request on an organization's host. */
let appDb: { db: Database; close: () => Promise<void> };
let dir: string;

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  cliDb = createTenantDatabase(owner.url, 2);
  appDb = createTenantDatabase(appRoleUrl(owner.url), 2);
});

afterAll(async () => {
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await appDb.close();
  await cliDb.close();
  await owner.close();
});

beforeEach(async () => {
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await clearAuditLog(owner.db);
  await owner.db.delete(appTable);
  for (const id of [RW, OTHER]) await owner.db.insert(organization).values({ id, name: id.toUpperCase(), slug: id === RW ? "run-wild" : id });
  await owner.db.insert(organizationDomain).values([
    { host: "runwild.meet.test", organizationId: RW, isPrimary: true },
    { host: "acme.meet.test", organizationId: OTHER, isPrimary: true },
  ]);
  // The webmail's app on the default organization, the one `--like` copies.
  await runAsTenant("default", () => installApp(cliDb.db, { name: "Soluma Mail", scopes: MAIL_SCOPES, createdBy: null, now: NOW }));
  // The same address has an account in each organization, as accounts are per organization.
  for (const org of [RW, OTHER, "default"]) {
    await owner.db.insert(user).values({ id: `${org}_maya`, organizationId: org, name: "Maya", email: "maya@example.com", emailVerified: true });
  }
  dir = await mkdtemp(path.join(tmpdir(), "meetpad-cli-"));
  resetApiRates();
  vi.unstubAllEnvs();
  return () => rm(dir, { recursive: true, force: true });
});

const actAsRequest = (secret: string, who = "maya@example.com") =>
  new Request("https://meet.test/api/v1/me", { headers: { authorization: `Bearer ${secret}`, "meetpad-act-as": who } });

/** The secret's answer on an organization's host: the person it acts as, or the refusal's status. */
async function onHost(organizationId: string, secret: string, who?: string): Promise<string | number> {
  const result = await runAsTenant(organizationId, () => authenticate(actAsRequest(secret, who), null, appDb.db, NOW));
  return result instanceof Response ? result.status : result.user.id;
}

describe("organizationIdFor", () => {
  it("finds an organization by its slug or its id, and nothing else", async () => {
    expect(await organizationIdFor(owner.db, "run-wild")).toBe(RW);
    expect(await organizationIdFor(owner.db, RW)).toBe(RW);
    expect(await organizationIdFor(owner.db, "nope")).toBeNull();
    // A slug that is another organization's id names two: refused, never a guess.
    await owner.db.update(organization).set({ slug: "acme-inc" }).where(eq(organization.id, OTHER));
    await owner.db.update(organization).set({ slug: OTHER }).where(eq(organization.id, RW));
    await expect(organizationIdFor(owner.db, OTHER)).rejects.toThrow(/give the id/);
  });
});

describe("create-app", () => {
  it("makes the organization's app with the scopes asked, its secret in a new 0600 file, working on that organization's host only", async () => {
    const file = path.join(dir, "secret");
    const made = await createAppWithSecretFile(cliDb.db, { organizationId: RW, name: "Soluma Mail", scopes: MAIL_SCOPES, secretFile: file, now: NOW });
    expect(made).not.toHaveProperty("secret");
    expect(made.scopes).toEqual(MAIL_SCOPES);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const secret = (await readFile(file, "utf8")).trim();
    expect(secret).toMatch(new RegExp(`^mp_app_${made.id}_`));

    const [row] = await owner.db.select().from(appTable).where(eq(appTable.id, made.id));
    expect(row).toMatchObject({ organizationId: RW, name: "Soluma Mail", scopes: MAIL_SCOPES, createdBy: null });
    expect(await onHost(RW, secret)).toBe(`${RW}_maya`);
    expect(await onHost(OTHER, secret)).toBe(401);
    expect(await onHost("default", secret)).toBe(401);

    const audit = await owner.db.select().from(auditEvent).where(eq(auditEvent.action, "app.created"));
    const mine = audit.find((a) => a.targetId === made.id);
    expect(mine).toMatchObject({ organizationId: RW, actorId: null, userAgent: "cli", data: { scopes: MAIL_SCOPES } });
    expect(JSON.stringify(audit)).not.toContain(secret.slice(-20));
  });

  it("copies the scopes of another organization's app (--like default/Soluma Mail)", async () => {
    expect(await scopesOfApp(cliDb.db, "default/Soluma Mail")).toEqual(MAIL_SCOPES);
    await expect(scopesOfApp(cliDb.db, "default/Nope")).rejects.toThrow(/No app "Nope" in default/);
    await expect(scopesOfApp(cliDb.db, "nobody/Soluma Mail")).rejects.toThrow(/No organization nobody/);
    await expect(scopesOfApp(cliDb.db, "Soluma Mail")).rejects.toThrow(/<organization>\/<app name>/);
  });

  it("refuses an existing file, and makes no app then", async () => {
    const file = path.join(dir, "taken");
    await writeFile(file, "keep me");
    await expect(createAppWithSecretFile(cliDb.db, { organizationId: RW, name: "Soluma Mail", scopes: MAIL_SCOPES, secretFile: file, now: NOW })).rejects.toThrow(/exists/);
    expect(await readFile(file, "utf8")).toBe("keep me");
    expect(await owner.db.select().from(appTable).where(eq(appTable.organizationId, RW))).toHaveLength(0);
  });

  it("refuses a second working app of the same name in the organization, and an unknown organization, without a file", async () => {
    await createAppWithSecretFile(cliDb.db, { organizationId: RW, name: "Soluma Mail", scopes: MAIL_SCOPES, secretFile: path.join(dir, "one"), now: NOW });
    await expect(createAppWithSecretFile(cliDb.db, { organizationId: RW, name: "soluma mail", scopes: MAIL_SCOPES, secretFile: path.join(dir, "two"), now: NOW })).rejects.toThrow(
      /already has a working app named/,
    );
    await expect(createAppWithSecretFile(cliDb.db, { organizationId: "nobody", name: "Soluma Mail", scopes: MAIL_SCOPES, secretFile: path.join(dir, "three"), now: NOW })).rejects.toThrow(
      /No organization nobody/,
    );
    await expect(stat(path.join(dir, "two"))).rejects.toThrow();
    await expect(stat(path.join(dir, "three"))).rejects.toThrow();
    // The same name in another organization is that organization's own app.
    await createAppWithSecretFile(cliDb.db, { organizationId: OTHER, name: "Soluma Mail", scopes: MAIL_SCOPES, secretFile: path.join(dir, "four"), now: NOW });
  });

  it("refuses a name or scopes the admin page refuses, before any file is made", async () => {
    const file = path.join(dir, "refused");
    await expect(createAppWithSecretFile(cliDb.db, { organizationId: RW, name: "x".repeat(61), scopes: MAIL_SCOPES, secretFile: file, now: NOW })).rejects.toThrow(/60/);
    await expect(createAppWithSecretFile(cliDb.db, { organizationId: RW, name: "Mail", scopes: [], secretFile: file, now: NOW })).rejects.toThrow(/scope/);
    await expect(stat(file)).rejects.toThrow();
  });

  it("removes the file, and leaves no app, when the install fails after the file is made", async () => {
    const file = path.join(dir, "lost");
    // The install's insert fails inside the database, after the file is open.
    await owner.db.execute(sql`CREATE FUNCTION refuse_app() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$`);
    await owner.db.execute(sql`CREATE TRIGGER refuse_app BEFORE INSERT ON "app" FOR EACH ROW EXECUTE FUNCTION refuse_app()`);
    try {
      await expect(createAppWithSecretFile(cliDb.db, { organizationId: RW, name: "Soluma Mail", scopes: MAIL_SCOPES, secretFile: file, now: NOW })).rejects.toThrow();
    } finally {
      await owner.db.execute(sql`DROP TRIGGER refuse_app ON "app"`);
      await owner.db.execute(sql`DROP FUNCTION refuse_app()`);
    }
    await expect(stat(file)).rejects.toThrow();
    expect(await owner.db.select().from(appTable).where(eq(appTable.organizationId, RW))).toHaveLength(0);
  });

  it("reads a scope list with commas or spaces, and refuses an unknown scope", () => {
    expect(parseScopeList("bookings:read, profile:read bookings:read")).toEqual(["profile:read", "bookings:read"]);
    expect(() => parseScopeList("profile:read,admin:all")).toThrow(/Unknown scope admin:all\. Known scopes: profile:read/);
    expect(() => parseScopeList(" ")).toThrow(/at least one scope/);
  });
});

describe("add-member", () => {
  const queued: { key: QueueKey; payload: unknown }[] = [];
  const deps = {
    env: { APP_URL: "https://meet.test", OIDC_ONLY: false, oidc: null, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") },
    enqueue: async (_tx: unknown, key: QueueKey, payload: unknown) => {
      queued.push({ key, payload });
    },
    now: () => NOW,
  };
  beforeEach(() => {
    queued.length = 0;
  });

  it("creates an active, verified member the webmail's app can act as, and sends no mail", async () => {
    await owner.db.insert(organizationSettings).values({ organizationId: RW, defaultTimeZone: "America/Chicago" });
    const result = await addMember(cliDb.db, RW, { email: " Test@RunWild.ai ", role: "user" }, deps);
    expect(result).toMatchObject({ status: "created", role: "user", invited: false });
    const [row] = await owner.db.select().from(user).where(eq(user.id, result.userId));
    expect(row).toMatchObject({ organizationId: RW, email: "test@runwild.ai", emailVerified: true, disabledAt: null, role: "user", timeZone: "America/Chicago" });
    expect(queued).toEqual([]);

    const file = path.join(dir, "secret");
    await createAppWithSecretFile(cliDb.db, { organizationId: RW, name: "Soluma Mail", scopes: MAIL_SCOPES, secretFile: file, now: NOW });
    expect(await onHost(RW, (await readFile(file, "utf8")).trim(), "test@runwild.ai")).toBe(result.userId);

    // Recorded as an invitation accepted at once: by the CLI, then by the account.
    const audit = await owner.db.select().from(auditEvent).where(eq(auditEvent.organizationId, RW));
    expect(audit.map((a) => a.action).toSorted()).toEqual(["app.created", "user.invitation_accepted", "user.invited"]);
    expect(audit.find((a) => a.action === "user.invited")).toMatchObject({ actorId: null, userAgent: "cli", data: { role: "user", via: "cli" } });
    const [invitation] = await owner.db.select().from(instanceInvitation).where(eq(instanceInvitation.organizationId, RW));
    expect(invitation).toMatchObject({ email: "test@runwild.ai", role: "user", acceptedAt: new Date(NOW) });
  });

  it("makes an administrator with role admin, and uses up an open invitation for the address", async () => {
    await owner.db.insert(instanceInvitation).values({ id: "inv1", organizationId: RW, email: "boss@runwild.ai", role: "user", createdAt: new Date(NOW), expiresAt: new Date(NOW + 86_400_000) });
    const result = await addMember(cliDb.db, RW, { email: "boss@runwild.ai", role: "admin", name: "The Boss" }, deps);
    expect(result).toMatchObject({ status: "created", role: "admin" });
    expect((await owner.db.select().from(user).where(eq(user.id, result.userId)))[0]).toMatchObject({ role: "admin", name: "The Boss" });
    const invitations = await owner.db.select().from(instanceInvitation).where(eq(instanceInvitation.organizationId, RW));
    expect(invitations).toEqual([expect.objectContaining({ id: "inv1", role: "admin", acceptedAt: new Date(NOW) })]);
  });

  it("with invite, queues the invitation email to the organization's own sign-in page", async () => {
    const result = await addMember(cliDb.db, RW, { email: "test@runwild.ai", role: "user", invite: true }, deps);
    expect(result.invited).toBe(true);
    expect(queued).toHaveLength(1);
    expect(queued[0].key).toBe("emailSend");
    const mail = openEmail(cipherFromEnv(deps.env).forOrganization(RW), queued[0].payload as EmailJobPayload);
    expect(mail).toMatchObject({ to: "test@runwild.ai", template: "instance-invitation", props: { inviterName: "RUNWILD", role: "user", url: "https://runwild.meet.test/login" } });
  });

  it("says a member is already there and changes nothing, in any case of the address", async () => {
    const first = await addMember(cliDb.db, RW, { email: "test@runwild.ai", role: "user" }, deps);
    const again = await addMember(cliDb.db, RW, { email: "TEST@runwild.ai", role: "admin", invite: true }, deps);
    expect(again).toEqual({ status: "exists", userId: first.userId, role: "user", invited: false });
    expect(queued).toEqual([]);
    expect(await owner.db.select().from(user).where(and(eq(user.organizationId, RW), eq(user.email, "test@runwild.ai")))).toHaveLength(1);
    // Maya of another organization is not Maya of this one.
    expect(await addMember(cliDb.db, RW, { email: "maya@example.com", role: "user" }, deps)).toMatchObject({ status: "exists", userId: `${RW}_maya` });
  });

  it("refuses a disabled or unverified account of that address, and an unknown organization", async () => {
    await owner.db.insert(user).values([
      { id: "off", organizationId: RW, name: "Off", email: "off@runwild.ai", emailVerified: true, disabledAt: new Date(NOW) },
      { id: "unproven", organizationId: RW, name: "Unproven", email: "unproven@runwild.ai", emailVerified: false },
    ]);
    await expect(addMember(cliDb.db, RW, { email: "off@runwild.ai", role: "user" }, deps)).rejects.toThrow(/turned off/);
    await expect(addMember(cliDb.db, RW, { email: "unproven@runwild.ai", role: "user" }, deps)).rejects.toThrow(/not verified/);
    await expect(addMember(cliDb.db, "nobody", { email: "test@runwild.ai", role: "user" }, deps)).rejects.toThrow(/No organization nobody/);
    await expect(addMember(cliDb.db, RW, { email: "not an address", role: "user" }, deps)).rejects.toThrow(/email address/);
  });

  it("refuses a new member when the plan's seats are taken", async () => {
    vi.stubEnv("MULTI_TENANT", "true");
    await owner.db.update(organization).set({ seatLimit: 1 }).where(eq(organization.id, RW));
    await expect(addMember(cliDb.db, RW, { email: "test@runwild.ai", role: "user" }, deps)).rejects.toThrow(/no free seats/);
    expect(await owner.db.select().from(user).where(eq(user.email, "test@runwild.ai"))).toHaveLength(0);
  });
});

describe("the commands as an operator runs them", () => {
  const run = promisify(execFile);
  const cli = (args: string[]) =>
    run(path.resolve("node_modules/.bin/tsx"), ["cli.ts", ...args], {
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "test",
        DATABASE_URL: owner.url,
        APP_URL: "https://meet.test",
        AUTH_SECRET: "test-secret-test-secret-test-secret-00",
        ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
        SMTP_HOST: "localhost",
        SMTP_FROM: "meetpad@example.com",
      },
    });

  it("create-app writes the secret to its file only, and prints what it did", { timeout: 90_000 }, async () => {
    const file = path.join(dir, "secret");
    const { stdout, stderr } = await cli(["create-app", "run-wild", "Soluma Mail", "--like", "default/Soluma Mail", "--secret-file", file]);
    const secret = (await readFile(file, "utf8")).trim();
    expect(secret).toMatch(/^mp_app_/);
    expect(stdout + stderr).not.toContain(secret.slice(-43));
    expect(stdout).toContain(`App "Soluma Mail" created for ${RW}`);
    expect(stdout).toContain("bookings:write");
    expect((await stat(file)).mode & 0o777).toBe(0o600);

    const { stdout: added } = await cli(["add-member", "run-wild", "test@runwild.ai"]);
    expect(added).toContain("test@runwild.ai is now a member of runwild");
    const { stdout: again } = await cli(["add-member", RW, "test@runwild.ai"]);
    expect(again).toContain("already a member");

    const refused = await cli(["add-member", "nobody", "test@runwild.ai"]).catch((error: { code: number; stderr: string }) => error);
    expect(refused).toMatchObject({ code: 1, stderr: expect.stringContaining("No organization nobody") });
    const help = await cli([]);
    expect(help.stdout).toMatch(/create-app <organization> <name>/);
    expect(help.stdout).toMatch(/add-member <organization> <email>/);
  });
});
