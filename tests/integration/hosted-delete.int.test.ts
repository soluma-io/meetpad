import { eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database, Tx } from "@/db/client";
import { auditEvent, booking, hostedAccount, membership, organization, organizationDomain, signup, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { recordAudit } from "@/features/audit/server/record";
import { createBooking } from "@/features/bookings/server/create";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { clearHostedCache } from "@/features/hosted/server/account";
import { deleteHostedOrganization, type DeleteDeps } from "@/features/hosted/server/delete";
import { DAY_MS } from "@/features/hosted/state";
import { createTeamEventType } from "@/features/teams/server/event-types";
import { createTeam } from "@/features/teams/server/service";
import { newId } from "@/lib/ids";
import { getProducer } from "@/lib/jobs/boss";
import { clearAuditLog, resetDatabase, testDatabase } from "./helpers";
import { booker, form, MON, NOW, person } from "./team-fixtures";
import { APP_ROLE, appRoleUrl, createAppRole, pgError, removeOtherOrganizations } from "./tenant-helpers";
import { type ColumnInfo, seedEveryTenantTable, tenantTables } from "./tenant-seed";

/**
 * Deleting a self-serve organization (ADR-0024): everything of it goes, nothing of anybody else's
 * does, and every doubt keeps it. Each table the catalog lists is counted before and after, so a
 * table nobody remembered is covered too.
 */

const ENV = {
  JITSI_BASE_URL: "https://meet.jit.si",
  PAYMENT_HOLD_MINUTES: 15,
  selfServe: { retentionDays: 30 },
  billing: { stripe: { secretKey: "sk_test_x", webhookSecret: "whsec_x" } },
};
vi.mock("@/lib/env", () => ({ getEnv: () => ENV }));

const TRIGGER_REFUSED = "P0001";
const TERMS = { retentionDays: 30, billing: true };
/** Paused for 31 days and told 3 days ago: due. */
const DUE = {
  trialEndsAt: new Date(NOW - 31 * DAY_MS),
  subscriptionStatus: null,
  endedAt: null,
  customerId: null as string | null,
  checkoutSessionId: null,
  pausedNoticeAt: new Date(NOW - 31 * DAY_MS),
  deletionNoticeAt: new Date(NOW - 2 * DAY_MS),
};

let owner: ReturnType<typeof testDatabase>;
let pool: Pool;
let app: { db: Database; close: () => Promise<void> };
let tenants: Map<string, ColumnInfo[]>;

const asked: string[] = [];
const deps = (over: Partial<DeleteDeps> = {}): DeleteDeps => ({
  terms: TERMS,
  now: () => NOW,
  hasLiveSubscription: async (customerId) => {
    asked.push(customerId);
    return false;
  },
  ...over,
});
const remove = (id = "acme", over: Partial<DeleteDeps> = {}) => deleteHostedOrganization(owner.db, id, deps(over));
const setAccount = (set: Partial<typeof hostedAccount.$inferInsert>, id = "acme") => owner.db.update(hostedAccount).set(set).where(eq(hostedAccount.organizationId, id));
const exists = async (id = "acme") => (await owner.db.$count(organization, eq(organization.id, id))) === 1;

async function organizationRow(id: string, account: Partial<typeof hostedAccount.$inferInsert> | null = DUE) {
  await owner.db.insert(organization).values({ id, name: id, slug: id });
  if (account) await owner.db.insert(hostedAccount).values({ id: newId(), organizationId: id, plan: "organization", ...DUE, ...account });
}
const queueJob = (organizationId: string | null) =>
  owner.db.execute(sql`INSERT INTO pgboss.job (name, data) VALUES ('email.send', ${JSON.stringify(organizationId ? { organizationId } : { x: 1 })}::jsonb)`);
const jobs = async () =>
  (await owner.db.execute<{ org: string | null }>(sql`SELECT data->>'organizationId' AS org FROM pgboss.job ORDER BY 1 NULLS LAST`)).rows.map((r) => r.org);

/** Rows of every table in `public` by organization; "-" for the rows of a table that names none. */
async function census(): Promise<Record<string, Record<string, number>>> {
  const { rows } = await pool.query<{ table: string; scoped: boolean }>(`
    SELECT c.relname AS table,
           EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped) AS scoped
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY 1`);
  const counts: Record<string, Record<string, number>> = {};
  for (const { table, scoped } of rows) {
    const by = table === "organization" ? "id" : scoped ? "coalesce(organization_id, '-')" : "'-'";
    const found = await pool.query<{ org: string; n: number }>(`SELECT ${by} AS org, count(*)::int AS n FROM "${table}" GROUP BY 1 ORDER BY 1`);
    counts[table] = Object.fromEntries(found.rows.map((r) => [r.org, r.n]));
  }
  return counts;
}
/** The census with one organization's rows taken out. */
const without = (counts: Awaited<ReturnType<typeof census>>, id: string) =>
  Object.fromEntries(Object.entries(counts).map(([table, { [id]: _gone, ...rest }]) => [table, rest]));

beforeAll(async () => {
  owner = testDatabase();
  pool = new Pool({ connectionString: owner.url, max: 2 });
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
  tenants = await tenantTables(owner.db);
  await getProducer(owner.url);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  await owner.db.execute(sql`DELETE FROM pgboss.job`);
  await app.close();
  await pool.end();
  await owner.close();
});
beforeEach(async () => {
  vi.stubEnv("MULTI_TENANT", "true");
  asked.length = 0;
  clearHostedCache();
  await owner.db.execute(sql`DELETE FROM pgboss.job`);
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
});

describe("an organization whose time is up", () => {
  it("goes with its rows in every table, and nobody else loses one", async () => {
    for (const id of ["acme", "beta"]) await organizationRow(id, null);
    await seedEveryTenantTable(pool, tenants, ["acme", "beta"]);
    await setAccount(DUE);
    for (const id of ["acme", "beta"]) {
      await owner.db.insert(organizationDomain).values({ host: `${id}.meetpad.test`, organizationId: id, kind: "subdomain", isPrimary: true });
      await owner.db.insert(signup).values({ id, tokenHash: id, email: "x@example.com", plan: "p", interval: "monthly", locale: "en", organizationId: id, expiresAt: new Date(NOW) });
    }
    for (const id of ["acme", "beta", "acme", null]) await queueJob(id);

    const before = await census();
    // The control: both have a row in every tenant table.
    for (const table of tenants.keys()) expect({ table, rows: before[table] }).toMatchObject({ table, rows: { acme: 1, beta: 1 } });

    expect(await remove()).toBe("deleted");

    const after = await census();
    expect(after).toEqual(without(before, "acme"));
    expect(Object.entries(after).filter(([, rows]) => rows.acme !== undefined)).toEqual([]);
    expect(await jobs()).toEqual(["beta", null]);
    await owner.db.delete(signup);
  });

  it("goes with people, teams, event types, bookings and an audit log that point at each other", async () => {
    for (const org of ["acme", "beta"]) {
      // Its trial still runs: a paused one takes no booking.
      await organizationRow(org, { trialEndsAt: new Date(NOW + DAY_MS) });
      await runAsTenant(org, async () => {
        const ada = `${org}-ada`;
        await person(app.db, ada, "Ada", { username: "ada", role: "admin", email: `ada@${org}.example` });
        const team = await createTeam(app.db, ada, { name: "Sales", slug: "sales", logoUrl: null, brandColor: null });
        await app.db.insert(membership).values({ teamId: team, userId: ada, isManager: true }).onConflictDoNothing();
        await createTeamEventType(app.db, { id: ada, role: "admin" }, team, "round_robin", form({ slug: "demo", title: "Demo" }));
        await createEventType(app.db, ada, form({ slug: "intro", title: "Intro" }), { defaultReminder: false });
        const host = (await findPublicHost(app.db, "ada"))!;
        const eventType = (await findPublicEventType(app.db, host.id, "intro"))!;
        await createBooking(app.db, { host, eventType, start: MON("09:00"), durationMin: 30, booker: booker(1), guests: [], now: NOW, source: "web" } as never);
        await recordAudit(app.db, { action: "user.invited", actor: { id: ada, label: "Ada" }, target: { type: "user", id: ada, label: "Ada" }, data: {} } as never);
      });
      await setAccount(DUE, org);
    }
    const before = await census();
    expect(before.booking).toEqual({ acme: 1, beta: 1 });
    expect(before.audit_event).toMatchObject({ acme: expect.any(Number), beta: expect.any(Number) });
    expect(await remove()).toBe("deleted");
    expect(await census()).toEqual(without(before, "acme"));
    expect(await exists("beta")).toBe(true);
  });

  it("asks Stripe first when it ever became a customer, and goes when nothing is live there", async () => {
    await organizationRow("acme", { customerId: "cus_1", subscriptionStatus: "canceled", endedAt: new Date(NOW - 30 * DAY_MS) });
    expect(await remove()).toBe("deleted");
    expect(asked).toEqual(["cus_1"]);
    expect(await exists()).toBe(false);
    expect(await remove()).toBe("kept");
  });
});

describe("is kept", () => {
  const soon = new Date(NOW - 2 * DAY_MS + 1);
  it.each<[string, Partial<typeof hostedAccount.$inferInsert>]>([
    ["told less than two days ago", { deletionNoticeAt: soon }],
    ["never told", { deletionNoticeAt: null }],
    ["never told that its pages are paused", { pausedNoticeAt: null }],
    ["told late that its pages are paused", { pausedNoticeAt: new Date(NOW - 10 * DAY_MS) }],
    ["told before it last paid", { subscriptionStatus: "canceled", endedAt: new Date(NOW - 30 * DAY_MS), deletionNoticeAt: new Date(NOW - 60 * DAY_MS) }],
    ["in its trial", { trialEndsAt: new Date(NOW + 1) }],
    ["paused for less than it was promised", { trialEndsAt: new Date(NOW - 30 * DAY_MS + 1) }],
    ["paying", { subscriptionStatus: "active" }],
    ["late with a payment Stripe still tries", { subscriptionStatus: "past_due" }],
  ])("%s", async (_why, account) => {
    await organizationRow("acme", account);
    const before = await census();
    expect(await remove()).toBe("kept");
    expect(await census()).toEqual(before);
  });

  it("when its data is kept for good, or no plan can be bought", async () => {
    await organizationRow("acme");
    expect(await remove("acme", { terms: { retentionDays: 0, billing: true } })).toBe("kept");
    expect(await remove("acme", { terms: { retentionDays: 30, billing: false } })).toBe("kept");
    expect(await exists()).toBe(true);
  });

  it("when Stripe shows a subscription its row doesn't know of, or can't be asked", async () => {
    await organizationRow("acme", { customerId: "cus_1" });
    expect(await remove("acme", { hasLiveSubscription: async () => true })).toBe("kept");
    const away = async () => {
      throw new Error("Stripe is away");
    };
    expect(await remove("acme", { hasLiveSubscription: away })).toBe("kept");
    expect(await exists()).toBe(true);
  });

  it.each(["suspended", "cancelled"])("while it is %s", async (status) => {
    await organizationRow("acme");
    await owner.db.update(organization).set({ status }).where(eq(organization.id, "acme"));
    expect(await remove()).toBe("kept");
    expect(await exists()).toBe(true);
  });

  it("when it is the server's own, or never signed itself up", async () => {
    await owner.db.insert(hostedAccount).values({ id: newId(), organizationId: "default", plan: "organization", ...DUE });
    await organizationRow("beta", null);
    expect(await remove("default")).toBe("kept");
    expect(await remove("beta")).toBe("kept");
    expect(await remove("nobody")).toBe("kept");
    expect([await exists("default"), await exists("beta")]).toEqual([true, true]);
    await owner.db.delete(hostedAccount);
  });

  it.each<[string, () => Promise<unknown>]>([
    ["it paid", () => setAccount({ subscriptionStatus: "active" })],
    ["it opened another Checkout", () => setAccount({ checkoutSessionId: "cs_2" })],
    ["its customer changed", () => setAccount({ customerId: "cus_2" })],
    ["its trial was made longer", () => setAccount({ trialEndsAt: new Date(NOW + DAY_MS) })],
    ["it was suspended", () => owner.db.update(organization).set({ status: "suspended" }).where(eq(organization.id, "acme"))],
  ])("when, while Stripe was asked, %s", async (_what, meanwhile) => {
    await organizationRow("acme", { customerId: "cus_1" });
    const hasLiveSubscription = async () => {
      await meanwhile();
      return false;
    };
    expect(await remove("acme", { hasLiveSubscription })).toBe("kept");
    expect(await exists()).toBe(true);
  });

  it("whole, with its jobs, when the deletion fails half-way", async () => {
    await organizationRow("acme");
    await queueJob("acme");
    // Fails once the organization's row is gone, after its jobs.
    await owner.db.execute(sql`CREATE FUNCTION fail_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$`);
    await owner.db.execute(sql`CREATE TRIGGER fail_delete AFTER DELETE ON "organization" FOR EACH ROW EXECUTE FUNCTION fail_delete()`);
    try {
      await expect(remove()).rejects.toThrow();
    } finally {
      await owner.db.execute(sql`DROP TRIGGER fail_delete ON "organization"`);
      await owner.db.execute(sql`DROP FUNCTION fail_delete()`);
    }
    expect(await exists()).toBe(true);
    expect(await jobs()).toEqual(["acme"]);
  });
});

describe("the audit log", () => {
  const entry = (organizationId: string) => ({ id: `${organizationId}-entry`, organizationId, action: "user.invited" });
  const name = (tx: Tx, id: string) => tx.execute(sql`SELECT set_config('app.audit_delete_organization', ${id}, true)`);
  /** What `statement` is refused with, run by `db` in a transaction that names `id` for deletion. */
  const refusal = async (db: Database, id: string | null, statement: ReturnType<typeof sql>) =>
    (
      await pgError(
        db.transaction(async (tx) => {
          if (id) await name(tx, id);
          await tx.execute(statement);
        }),
      )
    ).code;

  beforeEach(async () => {
    for (const id of ["acme", "beta"]) await organizationRow(id);
    await owner.db.insert(auditEvent).values([entry("acme"), entry("beta")]);
  });

  it("loses rows only of the organization the owner's transaction names", async () => {
    expect(await refusal(owner.db, null, sql`DELETE FROM audit_event WHERE organization_id = 'acme'`)).toBe(TRIGGER_REFUSED);
    expect(await refusal(owner.db, "", sql`DELETE FROM audit_event WHERE organization_id = 'acme'`)).toBe(TRIGGER_REFUSED);
    expect(await refusal(owner.db, "acme", sql`DELETE FROM audit_event WHERE organization_id = 'beta'`)).toBe(TRIGGER_REFUSED);
    expect(await refusal(owner.db, "acme", sql`DELETE FROM audit_event`)).toBe(TRIGGER_REFUSED);
    expect(await refusal(owner.db, "acme", sql`DELETE FROM organization WHERE id = 'beta'`)).toBe(TRIGGER_REFUSED);
    expect(await refusal(owner.db, null, sql`DELETE FROM organization WHERE id = 'beta'`)).toBe(TRIGGER_REFUSED);
    expect(await owner.db.$count(auditEvent)).toBe(2);
    await owner.db.transaction(async (tx) => {
      await name(tx, "acme");
      await tx.execute(sql`DELETE FROM audit_event WHERE organization_id = 'acme'`);
    });
    expect(await owner.db.select({ id: auditEvent.id }).from(auditEvent)).toEqual([{ id: "beta-entry" }]);
  });

  it("is never changed or emptied, whatever the transaction names", async () => {
    expect(await refusal(owner.db, "acme", sql`UPDATE audit_event SET action = 'x' WHERE organization_id = 'acme'`)).toBe(TRIGGER_REFUSED);
    expect(await refusal(owner.db, "acme", sql`TRUNCATE audit_event`)).toBe(TRIGGER_REFUSED);
    expect(await owner.db.$count(auditEvent)).toBe(2);
  });

  it("loses nothing to the app role, even when it names its own organization", async () => {
    const asAcme = (statement: ReturnType<typeof sql>) => runAsTenant("acme", () => refusal(app.db, "acme", statement));
    expect(await asAcme(sql`DELETE FROM audit_event WHERE organization_id = 'acme'`)).toBe(TRIGGER_REFUSED);
    expect(await asAcme(sql`UPDATE audit_event SET action = 'x'`)).toBe(TRIGGER_REFUSED);
    expect(await asAcme(sql`DELETE FROM organization WHERE id = 'acme'`)).toBe("42501");
    // Nor by a cascade, which runs as the owner: here with a right the role is never given.
    await owner.db.execute(sql.raw(`GRANT DELETE ON organization TO ${APP_ROLE}`));
    await owner.db.execute(sql.raw(`CREATE POLICY delete_for_test ON organization FOR DELETE TO ${APP_ROLE} USING (true)`));
    try {
      expect(await asAcme(sql`DELETE FROM organization WHERE id = 'acme'`)).toBe(TRIGGER_REFUSED);
    } finally {
      await owner.db.execute(sql.raw(`DROP POLICY delete_for_test ON organization`));
      await owner.db.execute(sql.raw(`REVOKE DELETE ON organization FROM ${APP_ROLE}`));
    }
    expect(await owner.db.$count(auditEvent)).toBe(2);
  });

  it("needs the name in each transaction: one deletion opens no door for the next", async () => {
    expect(await remove()).toBe("deleted");
    expect(await refusal(owner.db, null, sql`DELETE FROM audit_event WHERE organization_id = 'beta'`)).toBe(TRIGGER_REFUSED);
    expect(await owner.db.select({ id: auditEvent.id }).from(auditEvent)).toEqual([{ id: "beta-entry" }]);
  });
});

describe("the people of two organizations with one address", () => {
  it("are two accounts: the one in the other organization stays", async () => {
    for (const org of ["acme", "beta"]) {
      await organizationRow(org);
      await owner.db.insert(user).values({ id: `${org}-u`, organizationId: org, name: "Grace", email: "grace@example.com", emailVerified: true });
    }
    expect(await remove()).toBe("deleted");
    expect(await owner.db.select({ id: user.id }).from(user)).toEqual([{ id: "beta-u" }]);
    expect(await owner.db.$count(booking)).toBe(0);
  });
});
