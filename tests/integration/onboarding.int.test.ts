import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { eventType, eventTypeHost, eventTypeLocation, hostedAccount, instanceInvitation, membership, organization, organizationDomain, schedule, scheduleRule, session, team, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { applyTemplate, organizationSteps, suggestUsername } from "@/features/hosted/server/onboarding";
import { createTeam, inviteMember } from "@/features/teams/server/service";
import type { Locale, Namespace } from "@/lib/i18n/config";
import { translator } from "@/lib/i18n/translator";
import { idle } from "@/lib/actions";
import { clearAuditLog, resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * The first steps in a self-serve organization (ADR-0024): a first event type from a template, the
 * invitations and the setup list on Home, as the app role under row-level security.
 */

const A = "acme";
/** An organization its control plane made: no trial, no welcome steps. */
const B = "beta";

vi.mock("server-only", () => ({}));
const env = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/lib/env", () => ({ getEnv: () => env.current }));
let db: Database;
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
const signedIn = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => null,
  requireAdminAction: async () => {
    if (!signedIn.userId) return null;
    const [found] = await db.select().from(user).where(eq(user.id, signedIn.userId));
    return found?.role === "admin" ? found : null;
  },
}));
class Redirect extends Error {
  constructor(readonly href: string) {
    super(`redirect ${href}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Redirect(href);
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const locale = vi.hoisted(() => ({ current: "en" }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (path: string) => {
    const [namespace, ...rest] = path.split(".");
    const t = translator(locale.current as Locale, namespace as Namespace) as unknown as (key: string) => string;
    return (key: string) => t([...rest, key].join("."));
  },
}));
const queued = vi.hoisted(() => ({ jobs: [] as string[] }));
vi.mock("@/lib/jobs/enqueue", () => ({ enqueue: async (name: string) => void queued.jobs.push(name) }));

const actions = await import("@/features/hosted/server/onboarding-actions");
const { resendInvitationAction } = await import("@/features/admin-users/server/invite-actions");
const { invitePeople } = await import("@/features/admin-users/server/invite-people");

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
async function run<T>(org: string, action: () => Promise<T>): Promise<{ to?: string; state?: T }> {
  try {
    return { state: await runAsTenant(org, action) };
  } catch (error) {
    if (error instanceof Redirect) return { to: error.href };
    throw error;
  }
}
const choose = (fields: Record<string, string>, org = A) => run(org, () => actions.chooseTemplateAction(idle, form(fields)));
const invite = (emails: string, org = A) => run(org, () => actions.inviteTeammatesAction(idle, form({ emails })));
const person = (org: string, id: string, role: "admin" | "user", extra: object = {}) =>
  owner.db.insert(user).values({ id, organizationId: org, name: "Maya Chen", email: `${id}@example.com`, emailVerified: true, role, timeZone: "Europe/Berlin", ...extra });
const setupDone = async () => (await owner.db.select().from(hostedAccount).where(eq(hostedAccount.organizationId, A)))[0].setupDone;

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 4);
  db = app.db;
});
afterAll(async () => {
  const domains = (globalThis as { __meetpadDomains?: { pool: { end(): Promise<void> } } }).__meetpadDomains;
  await domains?.pool.end();
  delete (globalThis as { __meetpadDomains?: unknown }).__meetpadDomains;
  vi.unstubAllEnvs();
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  await app.close();
  await owner.close();
});
beforeEach(async () => {
  vi.stubEnv("MULTI_TENANT", "true");
  vi.stubEnv("DATABASE_URL", appRoleUrl(owner.url));
  env.current = {
    APP_URL: "https://meet.example.com",
    AUTH_SECRET: "test-secret-test-secret-test-secret-00",
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    TRUSTED_PROXIES: [],
    oauth: { google: null, microsoft: null, zoom: null },
    SIGNUP_MODE: "invite_only",
    OIDC_ONLY: false,
    oidc: null,
    meetingServer: null,
    platform: { domains: {}, defaultOffer: null, defaultBaseDomain: "meetpad.test", senders: {} },
    selfServe: { url: "https://app.meetpad.test", host: "app.meetpad.test", baseDomain: "meetpad.test", trialDays: 7, retentionDays: 30 },
    billing: { stripe: null },
  };
  locale.current = "en";
  queued.jobs = [];
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  for (const id of [A, B]) {
    await owner.db.insert(organization).values({ id, name: id === A ? "Acme Inc" : "Beta", slug: id });
    await owner.db.insert(organizationDomain).values({ host: `${id}.meetpad.test`, organizationId: id, isPrimary: true });
  }
  await owner.db.insert(hostedAccount).values({ id: "h1", organizationId: A, plan: "organization", trialEndsAt: new Date(Date.now() + 7 * 86_400_000) });
  await person(A, "maya", "admin");
  await person(A, "mo", "user");
  await person(B, "bo", "admin");
  signedIn.userId = "maya";
});

describe("the first event type", () => {
  it("is ready to book: an address, hours and the event type, in the person's language", async () => {
    locale.current = "de";
    expect(await choose({ template: "intro", username: "Maya" })).toEqual({ to: "/settings/welcome?step=invite" });
    expect((await owner.db.select().from(user).where(eq(user.id, "maya")))[0].username).toBe("maya");
    expect(await owner.db.select().from(eventType)).toMatchObject([
      { organizationId: A, ownerUserId: "maya", title: "Kennenlerngespräch", slug: "kennenlerngesprach", durationMinutes: 30, enabled: true, hidden: false },
    ]);
    expect(await owner.db.select().from(schedule)).toMatchObject([{ userId: "maya", isDefault: true, timeZone: "Europe/Berlin" }]);
    expect(await setupDone()).toEqual(["eventType"]);
  });

  it("is made once, however often the form is sent", async () => {
    await Promise.all([choose({ template: "demo", username: "maya" }), choose({ template: "demo", username: "maya" })]);
    expect(await choose({ template: "demo", username: "maya" })).toEqual({ to: "/settings/welcome?step=invite" });
    expect(await owner.db.$count(eventType)).toBe(1);
    expect(await setupDone()).toEqual(["eventType"]);
  });

  it("shared: makes the team with the person as host, and later members join in", async () => {
    expect(await choose({ template: "team", username: "maya" })).toEqual({ to: "/settings/welcome?step=invite" });
    expect(await owner.db.select().from(team)).toMatchObject([{ organizationId: A, name: "Acme Inc", slug: "acme" }]);
    expect(await owner.db.select().from(membership)).toMatchObject([{ userId: "maya", isManager: true }]);
    expect(await owner.db.select().from(eventType)).toMatchObject([{ schedulingType: "round_robin", assignAllTeamMembers: true, slug: "team-call" }]);
    expect(await owner.db.select().from(eventTypeHost)).toMatchObject([{ userId: "maya" }]);
    await Promise.all([1, 2].map(() => choose({ template: "team", username: "maya" })));
    expect(await owner.db.$count(team)).toBe(1);
    expect(await owner.db.$count(eventType)).toBe(1);
    expect(await owner.db.$count(eventTypeHost)).toBe(1);
  });

  it("shared: is made once by two submits at the same moment", async () => {
    await owner.db.update(user).set({ username: "maya" }).where(eq(user.id, "maya"));
    await Promise.all([1, 2, 3].map(() => choose({ template: "team" })));
    for (const table of [team, eventType, eventTypeHost, schedule]) expect(await owner.db.$count(table)).toBe(1);
  });

  it("shared: goes on where a run that was cut off stopped", async () => {
    // The process died right after the team was made: nobody is in it and nothing can be booked.
    await runAsTenant(A, () => createTeam(app.db, "maya", { name: "Acme Inc", slug: "acme", logoUrl: null, brandColor: null }));
    await choose({ template: "team", username: "maya" });
    expect(await owner.db.$count(team)).toBe(1);
    expect(await owner.db.select().from(eventTypeHost)).toMatchObject([{ userId: "maya" }]);
  });

  it("takes place where the organization can meet", async () => {
    const make = (locations: Parameters<typeof applyTemplate>[2]["locations"], title: string) =>
      runAsTenant(A, () => applyTemplate(app.db, { id: "maya", role: "admin" }, { template: "intro", title, organization: { name: "Acme", slug: A }, locations }));
    await make([{ kind: "google_meet", value: null }], "With Meet");
    expect(await owner.db.select().from(eventTypeLocation)).toMatchObject([{ kind: "google_meet" }]);
  });

  it("says what is wrong with the address, and makes nothing yet", async () => {
    await owner.db.update(user).set({ username: "mo-brandt" }).where(eq(user.id, "mo"));
    expect((await choose({ template: "intro", username: "mo-brandt" })).state?.fieldErrors).toEqual({ username: "This username is already taken" });
    expect((await choose({ template: "intro", username: "settings" })).state?.fieldErrors).toEqual({ username: "This username is reserved" });
    expect((await choose({ template: "intro" })).state?.fieldErrors?.username).toBeDefined();
    expect((await choose({ template: "nope", username: "maya" })).state?.fieldErrors?.template).toBeDefined();
    expect(await owner.db.$count(eventType)).toBe(0);
  });

  it.each([
    ["Maya Chen", "maya-chen"],
    ["Zoë", "zoe"],
    ["Al", ""],
    ["Team", ""],
    ["陳", ""],
  ])("suggests an address for %s", (name, expected) => expect(suggestUsername(name)).toBe(expected));
});

describe("inviting the team", () => {
  it("invites everyone as a member, like Settings > Users", async () => {
    expect(await invite("bob@example.com, eve@example.com")).toEqual({ to: "/home" });
    const rows = await owner.db.select().from(instanceInvitation);
    expect(rows.map((r) => [r.organizationId, r.email, r.role]).toSorted()).toEqual([
      [A, "bob@example.com", "user"],
      [A, "eve@example.com", "user"],
    ]);
    expect(queued.jobs).toEqual(["emailSend", "emailSend"]);
  });

  it("names the address that is wrong, or that has an account", async () => {
    expect((await invite("bob")).state?.fieldErrors?.emails).toContain("bob");
    expect((await invite("mo@example.com")).state?.fieldErrors?.emails).toContain("mo@example.com");
    expect(queued.jobs).toEqual([]);
  });
});

describe("how many invitations an organization can send before it pays", () => {
  const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => `p${from + i}@example.com`).join(", ");
  const LIMITED = { state: { status: "error", message: "Too many invitations sent today. Try again tomorrow." } };
  const resend = async (id: string) => run(A, () => resendInvitationAction(idle, form({ invitationId: id })));
  const pay = () => owner.db.update(hostedAccount).set({ subscriptionStatus: "active" }).where(eq(hostedAccount.organizationId, A));

  it("stops at 50 addresses a day, saving and sending nothing more, until it pays", async () => {
    for (const from of [0, 20]) expect(await invite(many(from, 20))).toEqual({ to: "/home" });
    expect(await invite(many(40, 11))).toEqual(LIMITED);
    expect(queued.jobs).toHaveLength(40);
    expect(await owner.db.$count(instanceInvitation)).toBe(40);
    await pay();
    expect(await invite(many(40, 11))).toEqual({ to: "/home" });
  });

  it("writes to one address three times a day at most, whichever way it is sent", async () => {
    expect(await invite("bob@example.com")).toEqual({ to: "/home" });
    const [{ id }] = await owner.db.select({ id: instanceInvitation.id }).from(instanceInvitation);
    expect((await resend(id)).state?.status).toBe("success");
    const maya = { id: "maya", role: "admin" as const };
    const teamId = await runAsTenant(A, () => createTeam(db, "maya", { name: "Sales", slug: "sales" } as never));
    const toTeam = (email: string) => runAsTenant(A, () => inviteMember(db, maya as never, teamId, { email } as never, Date.now()));
    await toTeam("Bob@example.com");
    await expect(toTeam("bob@example.com")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(await resend(id)).toEqual(LIMITED);
    expect(await invite("bob@example.com")).toEqual(LIMITED);
    expect(queued.jobs).toHaveLength(2);
  });

  it("doesn't count for an organization that did not sign itself up", async () => {
    signedIn.userId = "bo";
    const input = (from: number) => ({ emails: many(from, 20).split(", "), role: "user" as const });
    const [bo] = await owner.db.select().from(user).where(eq(user.id, "bo"));
    for (const from of [0, 20, 40]) expect(await runAsTenant(B, () => invitePeople(bo as never, input(from)))).toBeNull();
  });
});

describe("who may", () => {
  it.each([
    ["a member", A, "mo"],
    ["someone signed out", A, null],
    ["an administrator of another organization", A, "bo"],
    ["an administrator of an organization without a trial", B, "bo"],
  ])("refuses %s", async (_who, org, userId) => {
    signedIn.userId = userId;
    const refused = { state: { status: "error", message: "Only admins can do this." } };
    expect(await choose({ template: "team", username: "someone" }, org)).toEqual(refused);
    expect(await invite("x@example.com", org)).toEqual(refused);
    await run(org, () => actions.markSetupDoneAction("sso"));
    expect(await owner.db.$count(team)).toBe(0);
    expect(await owner.db.$count(instanceInvitation)).toBe(0);
    expect(await setupDone()).toEqual([]);
  });
});

describe("the setup list", () => {
  const steps = async () => runAsTenant(A, async () => organizationSteps(app.db, "maya", { organizationId: A, setupDone: await setupDone() }));

  it("starts open, and closes by what is there", async () => {
    await owner.db.delete(user).where(eq(user.id, "mo"));
    await choose({ template: "intro", username: "maya" });
    expect(await steps()).toEqual({ hours: false, share: false, invite: false, sso: false, domain: false });

    await owner.db.update(scheduleRule).set({ startTime: "10:00" }).where(eq(scheduleRule.weekday, 1));
    await owner.db.insert(organizationDomain).values({ host: "book.acme.example", organizationId: A, kind: "custom", isPrimary: false });
    await invite("bob@example.com");
    expect(await steps()).toEqual({ hours: true, share: false, invite: true, sso: false, domain: true });
  });

  it("closes a step that is said to be done, once, and knows no others", async () => {
    await Promise.all([1, 2, 3].map(() => run(A, () => actions.markSetupDoneAction("sso"))));
    await run(A, () => actions.markSetupDoneAction("eventType"));
    await run(A, () => actions.markSetupDoneAction("everything"));
    expect(await setupDone()).toEqual(["sso"]);
    expect(await steps()).toMatchObject({ sso: true, share: false });
  });

  it("counts nothing of another organization's", async () => {
    await owner.db.delete(user).where(eq(user.id, "mo"));
    await owner.db.insert(organizationDomain).values({ host: "book.beta.example", organizationId: B, kind: "custom", isPrimary: false });
    await owner.db.execute(sql`INSERT INTO instance_invitation (id, organization_id, email, role, created_at, expires_at) VALUES ('i1', ${B}, 'x@example.com', 'user', now(), now())`);
    expect(await steps()).toMatchObject({ invite: false, domain: false });
    expect(await owner.db.$count(session)).toBe(0);
  });
});
