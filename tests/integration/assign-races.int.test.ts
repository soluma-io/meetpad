import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database, Tx } from "@/db/client";
import { eventType, eventTypeHost, membership } from "@/db/schema";
import type { AttributeFilter } from "@/db/schema/attributes";
import { deleteAccount, type DeletionPayments } from "@/features/account/server/service";
import { attributeInputSchema } from "@/features/attributes/schemas";
import { deleteAttribute, listAttributes, saveAttribute, setMemberAttributes } from "@/features/attributes/server/service";
import { createEventType } from "@/features/event-types/server/service";
import type { TeamActor } from "@/features/teams/server/access";
import { createTeamEventType, setHosts, setManaged } from "@/features/teams/server/event-types";
import { leaveTeam, removeMember } from "@/features/teams/server/removal";
import { acceptInvitation, addMember, inviteMember, listMyInvitations } from "@/features/teams/server/service";
import { logger } from "@/lib/logger";
import { testDatabase } from "./helpers";
import { adminActor, code, form, manager, NOW, world } from "./team-fixtures";

/**
 * Who is in a team and who hosts or holds a copy of its event types, when two writes meet (TEAM-004…008, TEAM-020,
 * TEAM-023): one transaction is held open at its end, with every lock it took, while the other runs; then it commits.
 * Both orders, and both finish (no deadlock):
 *
 * - a join meets a collective or round-robin host save that switches "every team member" on;
 * - a member leaves the team (removed, leaves, account deleted) while a save, an attribute change or a host save would
 *   give them a copy or a host row: they never end as an ex-member with an attached copy or a host row;
 * - a template that takes addresses over (a stored `managed_slug_takeover`) mails whoever's address it takes, on a join,
 *   an attribute change and an API save;
 * - an attribute write logs a member in the way of the address only when they come to match.
 */

const ADMINS = new Set(["ada"]);
const who = (id: string): TeamActor => ({ id, role: ADMINS.has(id) ? "admin" : "user" });

const { db, close } = testDatabase();
afterAll(close);

const mail = vi.hoisted(() => ({ sent: [] as { key: string; to?: string; template?: string }[] }));
vi.mock("@/lib/env", async (orig) => ({ ...(await orig<typeof import("@/lib/env")>()), getEnv: () => ({ APP_URL: "https://cal.test", meetingServer: null }) }));
vi.mock("@/lib/crypto/encryption", async (orig) => ({ ...(await orig<typeof import("@/lib/crypto/encryption")>()), cipherFromEnv: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }) }));
vi.mock("@/lib/jobs/enqueue", () => ({
  enqueue: async (key: string, payload: { to?: string; template?: string }) => {
    mail.sent.push({ key, to: payload?.to, template: payload?.template });
    return "job";
  },
}));

let teamId: string;
beforeEach(async () => {
  teamId = await world(db); // ada (server admin, manager), bob, cy, dee in the team; eve outside it
  await manager(db, teamId, "ada");
  await adminActor(db, "ada");
  mail.sent.length = 0;
});
afterEach(() => vi.restoreAllMocks());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `base`, with its transactions held open at their end (their work done, every lock taken) until `release`. With
 * `deleting`, only a transaction that deletes from that table is held (an account's deletion runs several). `pid` is
 * the held transaction's server process, to see who waits for it.
 */
function holding(base: Database, deleting?: unknown) {
  const state = { pid: 0 };
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let reach = () => {};
  const reached = new Promise<void>((r) => (reach = r));
  const bind = <T extends object>(target: T, prop: string | symbol) => {
    const value = Reflect.get(target, prop);
    return typeof value === "function" ? value.bind(target) : value;
  };
  const held = new Proxy(base, {
    get(target, prop) {
      if (prop !== "transaction") return bind(target, prop);
      return (fn: (tx: Tx) => Promise<unknown>, config?: unknown) =>
        target.transaction(async (tx) => {
          let deletes = deleting === undefined;
          const spy = new Proxy(tx, {
            get(t, p) {
              if (p !== "delete") return bind(t, p);
              return (table: unknown) => {
                if (table === deleting) deletes = true;
                return t.delete(table as never);
              };
            },
          });
          const out = await fn(spy);
          if (deletes) {
            state.pid = ((await tx.execute(sql`select pg_backend_pid() as pid`)).rows as { pid: number }[])[0].pid;
            reach();
            await gate;
          }
          return out;
        }, config as never);
    },
  });
  return { db: held as Database, reached, release, state };
}

/** Whether a server process is waiting for a lock that `holder` has (not a timer: a slow but free write is not counted). */
async function blockedBy(holder: number): Promise<boolean> {
  const rows = (await db.execute(sql`select 1 from pg_stat_activity where ${holder}::int = any(pg_blocking_pids(pid)) limit 1`)).rows;
  return rows.length > 0;
}

/**
 * Runs `first` held open, then `second`; `waited` is whether `second` was seen waiting for a lock the held `first` has,
 * before it finished; releases `first`; both their outcomes.
 */
async function race(first: (db: Database) => Promise<unknown>, second: (db: Database) => Promise<unknown>, deleting?: unknown) {
  const h = holding(db, deleting);
  const one = code(first(h.db));
  await Promise.race([h.reached, one]);
  let done = false;
  const two = code(second(db)).then((r) => {
    done = true;
    return r;
  });
  let waited = false;
  for (let i = 0; i < 100 && !done && !waited; i++) {
    waited = h.state.pid !== 0 && (await blockedBy(h.state.pid)) && !done;
    if (!waited) await sleep(50);
  }
  h.release();
  return { first: await one, second: await two, waited };
}

const teamTypes = () => db.select({ id: eventType.id }).from(eventType).where(eq(eventType.teamId, teamId));
const hostsOf = async (id: string) => (await db.select().from(eventTypeHost).where(eq(eventTypeHost.eventTypeId, id))).map((h) => h.userId).sort();
const inTeam = async (userId: string) => (await db.select().from(membership).where(and(eq(membership.teamId, teamId), eq(membership.userId, userId)))).length > 0;
/** What an ex-member must not have: a copy still attached to one of the team's templates, or a host row on its types. */
async function leftovers(userId: string) {
  const ids = (await teamTypes()).map((t) => t.id);
  const copies = await db.select({ id: eventType.id }).from(eventType).where(and(eq(eventType.ownerUserId, userId), isNotNull(eventType.parentId), inArray(eventType.parentId, ids)));
  const hosts = await db.select().from(eventTypeHost).where(and(eq(eventTypeHost.userId, userId), inArray(eventTypeHost.eventTypeId, ids)));
  return { copies: copies.length, hosts: hosts.length };
}

async function join(userId: string, on: Database = db) {
  await inviteMember(db, who("ada"), teamId, { email: `${userId}@example.com` }, NOW);
  const me = { id: userId, email: `${userId}@example.com`, emailVerified: true };
  const [invite] = await listMyInvitations(db, me, NOW);
  await acceptInvitation(on, me, invite.id, NOW);
}

const hostsInput = (patch: Record<string, unknown> = {}) => ({ hosts: [], assignAll: false, roundRobinWindowDays: 30, ...patch, now: NOW });
const host = (userId: string) => ({ userId, isFixed: true, weight: 100, priority: 2 });

describe("a join and a collective or round-robin host save that switches every team member on", () => {
  for (const kind of ["round_robin", "collective"] as const) {
    it(`${kind}: the join waits for a held save, then is a host`, async () => {
      const id = await createTeamEventType(db, who("ada"), teamId, kind, form({ slug: "demo" }));
      await setHosts(db, who("ada"), teamId, id, hostsInput({ hosts: [host("ada")] }));
      const r = await race((d) => setHosts(d, who("ada"), teamId, id, hostsInput({ assignAll: true })), (d) => join("eve", d));
      expect(r).toEqual({ first: "OK", second: "OK", waited: true });
      expect(await hostsOf(id)).toEqual(["ada", "bob", "cy", "dee", "eve"]);
    });

    it(`${kind}: the save waits for a held join, then makes the joiner a host`, async () => {
      const id = await createTeamEventType(db, who("ada"), teamId, kind, form({ slug: "demo" }));
      await setHosts(db, who("ada"), teamId, id, hostsInput({ hosts: [host("ada")] }));
      const r = await race((d) => join("eve", d), (d) => setHosts(d, who("ada"), teamId, id, hostsInput({ assignAll: true })));
      expect(r).toEqual({ first: "OK", second: "OK", waited: true });
      expect(await hostsOf(id)).toEqual(["ada", "bob", "cy", "dee", "eve"]);
    });
  }
});

/** The ways out of a team, for "cy". */
const none = async () => {};
const hooks = { onCancelled: none, onReassigned: none };
const payments: DeletionPayments = { enqueue: async () => {}, closeCheckout: async () => {}, sendRefund: async () => {}, cipher: { encrypt: (s: string) => s, decrypt: (s: string) => s } } as never;
const exits: Record<string, (d: Database) => Promise<unknown>> = {
  "is removed": (d) => removeMember(d, { actorId: who("ada"), teamId, userId: "cy", futureBookings: "reassign", now: NOW }, hooks),
  leaves: (d) => leaveTeam(d, { actor: who("cy"), teamId, now: NOW }, hooks),
  "deletes their account": (d) => deleteAccount(d, "cy", NOW, { payments, emails: { appUrl: "https://cal.test", cipher: payments.cipher, enqueue: async () => {} } as never }),
};

/** The writes that hand out copies or host rows, each set up so that it would give one to "cy". */
type Giver = { setup: () => Promise<(d: Database) => Promise<unknown>>; refusals: string[] };
const givers: Record<string, Giver> = {
  "a managed save with every team member": {
    refusals: [],
    setup: async () => {
      const id = await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "intro" }));
      return (d) => setManaged(d, who("ada"), teamId, id, { lockedFields: [], assignees: [], assignAll: true, now: NOW });
    },
  },
  "an attribute deleted, after which they match the filter": {
    refusals: [],
    setup: async () => {
      const level = await saveAttribute(db, who("ada"), teamId, null, attributeInputSchema.parse({ name: "Level", slug: "level", type: "single_select", options: [{ value: "Senior" }] }));
      const senior = (await listAttributes(db, who("ada"), teamId)).find((a) => a.id === level)!.options[0].id;
      await setMemberAttributes(db, who("ada"), teamId, "cy", [{ attributeId: level, optionId: senior, value: null, weight: null }]);
      const filter: AttributeFilter = { match: "all", conditions: [{ attributeId: level, operator: "not_in", value: { kind: "options", optionIds: [senior] } }] };
      const id = await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "welcome" }));
      await setManaged(db, who("ada"), teamId, id, { lockedFields: [], assignees: [], assignAll: true, assigneeFilter: filter, now: NOW });
      return (d) => deleteAttribute(d, who("ada"), teamId, level);
    },
  },
  "a round-robin host save with every team member": {
    refusals: [],
    setup: async () => {
      const id = await createTeamEventType(db, who("ada"), teamId, "round_robin", form({ slug: "demo" }));
      return (d) => setHosts(d, who("ada"), teamId, id, hostsInput({ assignAll: true }));
    },
  },
  "a collective host save that names them": {
    refusals: ["NOT_A_HOST"],
    setup: async () => {
      const id = await createTeamEventType(db, who("ada"), teamId, "collective", form({ slug: "standup" }));
      await setHosts(db, who("ada"), teamId, id, hostsInput({ hosts: [host("ada"), host("cy")] }));
      return (d) => setHosts(d, who("ada"), teamId, id, hostsInput({ hosts: [host("ada"), host("bob"), host("cy")] }));
    },
  },
};

describe("a member who leaves the team while a write would give them a copy or a host row", () => {
  for (const [exitName, exit] of Object.entries(exits)) {
    for (const [giverName, giver] of Object.entries(givers)) {
      it(`${exitName} while ${giverName} is held: no attached copy or host row stays`, async () => {
        const give = await giver.setup();
        const r = await race(give, exit);
        expect(r.first).toBe("OK");
        expect(r.second).toBe("OK");
        expect(r.waited).toBe(true);
        expect(await inTeam("cy")).toBe(false);
        expect(await leftovers("cy")).toEqual({ copies: 0, hosts: 0 });
      });

      it(`${giverName} while the member, held, ${exitName}: no attached copy or host row stays`, async () => {
        const give = await giver.setup();
        const r = await race(exit, give, membership);
        expect(r.first).toBe("OK");
        expect(["OK", ...giver.refusals]).toContain(r.second);
        expect(r.waited).toBe(true);
        expect(await inTeam("cy")).toBe(false);
        expect(await leftovers("cy")).toEqual({ copies: 0, hosts: 0 });
      });
    }
  }

  it("an attribute change for a member being removed waits, then finds them gone", async () => {
    const dept = await saveAttribute(db, who("ada"), teamId, null, attributeInputSchema.parse({ name: "Dept", slug: "dept", type: "single_select", options: [{ value: "Sales" }] }));
    const sales = (await listAttributes(db, who("ada"), teamId)).find((a) => a.id === dept)!.options[0].id;
    const id = await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "intro" }));
    const filter: AttributeFilter = { match: "all", conditions: [{ attributeId: dept, operator: "in", value: { kind: "options", optionIds: [sales] } }] };
    await setManaged(db, who("ada"), teamId, id, { lockedFields: [], assignees: [], assignAll: true, assigneeFilter: filter, now: NOW });
    const r = await race(exits["is removed"], (d) => setMemberAttributes(d, who("ada"), teamId, "cy", [{ attributeId: dept, optionId: sales, value: null, weight: null }]), membership);
    expect(r).toEqual({ first: "OK", second: "MEMBER_NOT_FOUND", waited: true });
    expect(await leftovers("cy")).toEqual({ copies: 0, hosts: 0 });
  });

  for (const kind of ["round_robin", "managed"] as const) {
    it(`a ${kind} event type made while a removal is held (the team had none) waits for it, then leaves them out`, async () => {
      const r = await race(exits["is removed"], async (d) => {
        const id = await createTeamEventType(d, who("ada"), teamId, kind, form({ slug: "late" }));
        if (kind === "managed") await setManaged(d, who("ada"), teamId, id, { lockedFields: [], assignees: [], assignAll: true, now: NOW });
        else await setHosts(d, who("ada"), teamId, id, hostsInput({ assignAll: true }));
      }, membership);
      expect(r).toEqual({ first: "OK", second: "OK", waited: true });
      expect(await leftovers("cy")).toEqual({ copies: 0, hosts: 0 });
    });
  }
});

describe("every way in and out at once, without holds", () => {
  it("never deadlocks, and leaves no ex-member with a copy or a host row", async () => {
    for (let round = 0; round < 5; round++) {
      teamId = await world(db);
      await manager(db, teamId, "ada");
      const managed = await givers["a managed save with every team member"].setup();
      const attribute = await givers["an attribute deleted, after which they match the filter"].setup();
      const rr = await givers["a round-robin host save with every team member"].setup();
      const collective = await givers["a collective host save that names them"].setup();
      const results = await Promise.all([
        code(managed(db)),
        code(attribute(db)),
        code(rr(db)),
        code(collective(db)),
        code(join("eve")),
        // An administrator adds her as she accepts her invitation: the invitation's row comes after the team's lock.
        code(addMember(db, who("ada"), teamId, "eve")),
        code(exits[round % 2 ? "leaves" : "is removed"](db)),
        code(removeMember(db, { actorId: who("ada"), teamId, userId: "dee", futureBookings: "cancel", now: NOW }, hooks)),
      ]);
      expect(results.filter((r) => !["OK", "NOT_A_HOST", "ALREADY_MEMBER", "INVITATION_NOT_FOUND"].includes(r as string))).toEqual([]);
      expect(await inTeam("eve")).toBe(true);
      expect(await leftovers("cy")).toEqual({ copies: 0, hosts: 0 });
      expect(await leftovers("dee")).toEqual({ copies: 0, hosts: 0 });
    }
  });
});

describe("a template that takes addresses over mails whoever's address it takes", () => {
  async function takingOver() {
    const id = await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "intro" }));
    await setManaged(db, who("ada"), teamId, id, { lockedFields: [], assignees: [], assignAll: true, now: NOW });
    await db.update(eventType).set({ managedSlugTakeover: true }).where(eq(eventType.id, id));
    mail.sent.length = 0;
    return id;
  }
  const renamed = () => mail.sent.filter((m) => m.template === "event-type-renamed").map((m) => m.to);

  it("on a join", async () => {
    await takingOver();
    await createEventType(db, "eve", form({ slug: "intro" }));
    await join("eve");
    expect(renamed()).toEqual(["eve@example.com"]);
  });

  it("on an attribute change", async () => {
    const dept = await saveAttribute(db, who("ada"), teamId, null, attributeInputSchema.parse({ name: "Dept", slug: "dept", type: "single_select", options: [{ value: "Sales" }] }));
    const sales = (await listAttributes(db, who("ada"), teamId)).find((a) => a.id === dept)!.options[0].id;
    const id = await takingOver();
    const filter: AttributeFilter = { match: "all", conditions: [{ attributeId: dept, operator: "in", value: { kind: "options", optionIds: [sales] } }] };
    await setManaged(db, who("ada"), teamId, id, { lockedFields: [], assignees: [], assignAll: true, assigneeFilter: filter, now: NOW });
    await createEventType(db, "cy", form({ slug: "intro" }));
    mail.sent.length = 0;
    await setMemberAttributes(db, who("ada"), teamId, "cy", [{ attributeId: dept, optionId: sales, value: null, weight: null }]);
    expect(renamed()).toEqual(["cy@example.com"]);
  });

  it("on an API save", async () => {
    const id = await takingOver();
    await db.delete(eventType).where(and(eq(eventType.parentId, id), eq(eventType.ownerUserId, "dee")));
    await createEventType(db, "dee", form({ slug: "intro" }));
    const { putApiHosts } = await import("@/features/api/server/team-event-types");
    const result = await putApiHosts(db, who("ada"), teamId, id, { hosts: [], assignAll: true }, NOW);
    expect(result).toMatchObject({ ok: true });
    expect(renamed()).toEqual(["dee@example.com"]);
  });
});

describe("a member in the way of the address, on attribute writes", () => {
  it("is logged when they come to match, not again on later writes", async () => {
    const dept = await saveAttribute(db, who("ada"), teamId, null, attributeInputSchema.parse({ name: "Dept", slug: "dept", type: "single_select", options: [{ value: "Sales" }, { value: "Support" }] }));
    const [sales, support] = (await listAttributes(db, who("ada"), teamId)).find((a) => a.id === dept)!.options.map((o) => o.id);
    const id = await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "intro" }));
    const filter: AttributeFilter = { match: "all", conditions: [{ attributeId: dept, operator: "in", value: { kind: "options", optionIds: [sales] } }] };
    await setManaged(db, who("ada"), teamId, id, { lockedFields: [], assignees: [], assignAll: true, assigneeFilter: filter, now: NOW });
    await createEventType(db, "cy", form({ slug: "intro" }));
    const info = vi.spyOn(logger, "info");
    const clashes = () => info.mock.calls.filter(([event]) => event === "managed.slug_clash").map(([, data]) => (data as { userId: string }).userId);
    const set = (userId: string, optionId: string) => setMemberAttributes(db, who("ada"), teamId, userId, [{ attributeId: dept, optionId, value: null, weight: null }]);
    await set("cy", sales);
    expect(clashes()).toEqual(["cy"]);
    await set("dee", support);
    await set("bob", sales);
    expect(clashes()).toEqual(["cy"]);
  });
});

describe("PUT …/hosts takes as many as the screens", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => host(`u${i}`));
  const paths = (result: { ok: boolean; details?: { path: string; issue: string }[] }) => (result.ok ? [] : (result.details ?? []));

  it("200 members of a managed event type, 50 hosts of a round-robin one", async () => {
    const { putApiHosts } = await import("@/features/api/server/team-event-types");
    const managed = await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "intro" }));
    const rr = await createTeamEventType(db, who("ada"), teamId, "round_robin", form({ slug: "demo" }));
    // Within the limit, the ids are read: these are not members (422 on `hosts`, not on the count).
    expect(paths(await putApiHosts(db, who("ada"), teamId, managed, { hosts: many(200) }, NOW))).toEqual([{ path: "hosts", issue: "Not a member of the team" }]);
    expect(paths(await putApiHosts(db, who("ada"), teamId, rr, { hosts: many(50) }, NOW))).toEqual([{ path: "hosts", issue: "Not a member of the team" }]);
    // Past it, the count is refused before anything is read.
    expect(paths(await putApiHosts(db, who("ada"), teamId, managed, { hosts: many(201) }, NOW)).map((d) => d.path)).toEqual(["hosts"]);
    expect(paths(await putApiHosts(db, who("ada"), teamId, managed, { hosts: many(201) }, NOW))[0].issue).not.toBe("Not a member of the team");
    const tooMany = paths(await putApiHosts(db, who("ada"), teamId, rr, { hosts: many(51) }, NOW));
    expect(tooMany.map((d) => d.path)).toEqual(["hosts"]);
    expect(tooMany[0].issue).not.toBe("Not a member of the team");
  });
});

