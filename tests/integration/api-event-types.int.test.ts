import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eventType, membership } from "@/db/schema";
import { type ApiResult, createApiEventType, deleteApiEventType, getApiEventType, patchApiEventType } from "@/features/api/server/event-types";
import {
  createApiTeamEventType,
  deleteApiTeamEventType,
  getApiTeamEventType,
  listApiTeamEventTypes,
  patchApiTeamEventType,
  putApiHosts,
} from "@/features/api/server/team-event-types";
import { createBooking } from "@/features/bookings/server/service";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { createTeamEventType, setHosts, setManaged } from "@/features/teams/server/event-types";
import { createTeam, updateTeam } from "@/features/teams/server/service";
import { authenticate, resetApiRates } from "@/lib/api/auth";
import { testDatabase } from "./helpers";
import { adminActor, apiAuth, booker, form, manager, MON, NOW, world } from "./team-fixtures";
import type { TeamActor } from "@/features/teams/server/access";

/** The person acting, as a signed-in session would carry them. */
const who = (id: string): TeamActor => ({ id, role: "user" });

/** Event types through the API (API-009): the editor's schemas, ownership, the team's managers. */

const { db, close } = testDatabase();
afterAll(close);

const ctx = { appUrl: "https://cal.test", username: "ada" };
const body = (patch: Record<string, unknown> = {}) => ({ title: "Intro", slug: "intro", ...patch });
const questions = [
  { key: "company", type: "short_text", label: "Company", placeholder: null, required: false, hidden: false, options: [], condition: null },
  { key: "size", type: "select", label: "Size", placeholder: null, required: false, hidden: false, options: ["small", "large"], condition: { questionKey: "company", operator: "contains", value: ["inc"] } },
];
const locations = [
  { kind: "in_person", value: "1 Main St" },
  { kind: "link", value: "https://meet.example.com/x" },
];

/** The error code and detail paths of a failed answer; throws on success. */
function failure(result: ApiResult<unknown>) {
  if (result.ok) throw new Error("expected a failure");
  return { code: result.code, paths: (result.details ?? []).map((d) => d.path) };
}
function data<T>(result: ApiResult<T>): T {
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return result.data;
}

let teamId: string;
/** ada, a server admin who is not in the team, signed in. */
let admin: TeamActor;

beforeEach(async () => {
  teamId = await world(db);
  // bob manages the team; cy and dee are members; ada (an admin) and eve are not in it.
  await manager(db, teamId, "bob");
  admin = await adminActor(db, "ada");
});

describe("personal event types (API-009)", () => {
  it("creates with questions and locations, reads them back, and a PATCH of the title leaves them", async () => {
    const created = data(await createApiEventType(db, "ada", body({ questions, locations }), ctx));
    expect(created.questions?.map((q) => q.key)).toEqual(["company", "size"]);
    expect(created.questions?.[1].condition).toMatchObject({ questionKey: "company" });
    expect(created.locations.map((l) => l.kind)).toEqual(["in_person", "link"]);
    expect(created.url).toBe("https://cal.test/ada/intro");

    const read = (await getApiEventType(db, "ada", created.id, ctx))!;
    expect(read.questions).toEqual(created.questions);

    const patched = data(await patchApiEventType(db, "ada", created.id, { title: "Renamed" }, ctx));
    expect(patched.title).toBe("Renamed");
    expect(patched.questions).toEqual(created.questions);
    expect(patched.locations).toEqual(created.locations);
  });

  it("refuses a duplicate slug, a bad question type and an unknown schedule", async () => {
    data(await createApiEventType(db, "ada", body(), ctx));
    expect(failure(await createApiEventType(db, "ada", body(), ctx)).code).toBe("conflict");
    const badType = failure(await createApiEventType(db, "ada", body({ slug: "two", questions: [{ ...questions[0], type: "nope" }] }), ctx));
    expect(badType.code).toBe("validation_failed");
    expect(badType.paths).toContain("questions.0.type");
    const badSchedule = failure(await createApiEventType(db, "ada", body({ slug: "three", scheduleId: "missing" }), ctx));
    expect(badSchedule).toMatchObject({ code: "validation_failed", paths: ["scheduleId"] });
  });

  it("gives another person's event type not_found on GET, PATCH and DELETE, even with upcoming bookings", async () => {
    const created = data(await createApiEventType(db, "ada", body({ minNoticeMinutes: 0 }), ctx));
    const host = (await findPublicHost(db, "ada"))!;
    const et = (await findPublicEventType(db, host.id, "intro"))!;
    await createBooking(db, { host, eventType: et, start: MON("10:00"), durationMin: 30, booker: booker(), guests: [], now: NOW });

    expect(await getApiEventType(db, "bob", created.id, { appUrl: ctx.appUrl, username: "bob" })).toBeNull();
    expect(failure(await patchApiEventType(db, "bob", created.id, { title: "x" }, ctx)).code).toBe("not_found");
    expect(failure(await deleteApiEventType(db, { id: "bob", role: "user", viaApp: true }, created.id, NOW)).code).toBe("not_found");
    // The owner is told about the bookings, as in the dashboard.
    expect(failure(await deleteApiEventType(db, { id: "ada", role: "user", viaApp: true }, created.id, NOW)).code).toBe("conflict");
    expect(await getApiEventType(db, "ada", created.id, ctx)).not.toBeNull();
  });

  it("deletes an event type with no bookings", async () => {
    const created = data(await createApiEventType(db, "ada", body(), ctx));
    expect(data(await deleteApiEventType(db, { id: "ada", role: "user", viaApp: true }, created.id, NOW))).toBeNull();
    expect(await getApiEventType(db, "ada", created.id, ctx)).toBeNull();
  });

  it("keeps the template's value for a locked field on a managed copy", async () => {
    const template = await createTeamEventType(
      db,
      admin,
      teamId,
      "managed",
      form({ title: "Template", slug: "tpl" }),
    );
    await setManaged(db, admin, teamId, template, { lockedFields: ["title"], assignees: ["cy"], now: NOW });
    const [copy] = await db.select().from(eventType).where(eq(eventType.parentId, template));
    const patched = data(await patchApiEventType(db, "cy", copy.id, { title: "Mine" }, { appUrl: ctx.appUrl, username: "cy" }));
    expect(patched.title).toBe("Template");
  });
});

describe("prices and refund policies (PAY-002, PAY-004)", () => {
  const notice = { kind: "notice", hours: 48, latePercent: 50 };

  it("reads and writes `price` as one object and the refund policy, never the editor's two price fields", async () => {
    const created = data(await createApiEventType(db, "ada", body({ price: { amount: 5000, currency: "EUR" }, refundPolicy: notice }), ctx));
    expect(created.price).toEqual({ amount: 5000, currency: "EUR" });
    expect(created.refundPolicy).toEqual(notice);
    expect(created).not.toHaveProperty("priceAmount");
    expect(created).not.toHaveProperty("priceCurrency");
    expect((await getApiEventType(db, "ada", created.id, ctx))!.price).toEqual({ amount: 5000, currency: "EUR" });

    // A PATCH without `price` keeps it; the editor's field names are not part of the API and change nothing.
    const renamed = data(await patchApiEventType(db, "ada", created.id, { title: "Paid intro", priceAmount: 1 }, ctx));
    expect(renamed.price).toEqual({ amount: 5000, currency: "EUR" });
    expect(data(await patchApiEventType(db, "ada", created.id, { price: { amount: 1500, currency: "USD" } }, ctx)).price).toEqual({ amount: 1500, currency: "USD" });

    const free = data(await patchApiEventType(db, "ada", created.id, { price: null, refundPolicy: { kind: "full" } }, ctx));
    expect(free.price).toBeNull();
    expect(free.refundPolicy).toEqual({ kind: "full" });
    expect(data(await createApiEventType(db, "ada", body({ slug: "free" }), ctx)).price).toBeNull();
  });

  it("names the price's problems under `price`", async () => {
    const created = data(await createApiEventType(db, "ada", body(), ctx));
    const patch = (form: Record<string, unknown>) => patchApiEventType(db, "ada", created.id, form, ctx);
    expect(failure(await patch({ price: { amount: 10, currency: "EUR" } }))).toEqual({ code: "validation_failed", paths: ["price.amount"] });
    expect(failure(await patch({ price: { amount: 5000, currency: "XYZ" } })).paths).toEqual(["price.currency"]);
    expect(failure(await patch({ price: { amount: "50", currency: "EUR" } })).paths).toEqual(["price.amount"]);
    expect(failure(await patch({ price: { amount: 5000, currency: "EUR", extra: 1 } })).paths).toEqual(["price"]);
    expect(failure(await patch({ price: 50 })).paths).toEqual(["price"]);
    expect(failure(await patch({ price: { amount: 5000, currency: "EUR" }, seatsPerSlot: 5 })).paths).toContain("price.amount");
    expect(failure(await patch({ refundPolicy: { kind: "notice", hours: 0, latePercent: 100 } })).paths.sort()).toEqual(["refundPolicy.hours", "refundPolicy.latePercent"]);
    expect((await getApiEventType(db, "ada", created.id, ctx))!.price).toBeNull();
  });

  it("does the same for team event types", async () => {
    const created = data(await createApiTeamEventType(db, who("bob"), teamId, body({ schedulingType: "collective", price: { amount: 2000, currency: "GBP" }, refundPolicy: { kind: "none" } })));
    expect(created.price).toEqual({ amount: 2000, currency: "GBP" });
    expect(created.refundPolicy).toEqual({ kind: "none" });
    expect(created).not.toHaveProperty("priceAmount");
    expect(data(await getApiTeamEventType(db, who("bob"), teamId, created.id)).price).toEqual({ amount: 2000, currency: "GBP" });
    const patched = data(await patchApiTeamEventType(db, who("bob"), teamId, created.id, { price: null }));
    expect(patched.price).toBeNull();
    expect(failure(await patchApiTeamEventType(db, who("bob"), teamId, created.id, { price: { amount: 1, currency: "JPY" } })).paths).toEqual(["price.amount"]);
  });
});

describe("team event types (API-009)", () => {
  it("lets the team's manager create a round-robin type and set weighted hosts; members read only", async () => {
    const created = data(await createApiTeamEventType(db, who("bob"), teamId, body({ schedulingType: "round_robin" })));
    expect(created.schedulingType).toBe("round_robin");

    const put = data(
      await putApiHosts(
        db,
        who("bob"),
        teamId,
        created.id,
        {
          hosts: [
            { userId: "cy", isFixed: false, weight: 200, priority: 2 },
            { userId: "dee", isFixed: false, weight: 50, priority: 2 },
          ],
          roundRobinWindowDays: 30,
        },
        NOW,
      ),
    );
    expect(put.hosts.map((h) => [h.userId, h.weight]).sort()).toEqual([["cy", 200], ["dee", 50]]);

    for (const result of [
      await createApiTeamEventType(db, who("cy"), teamId, body({ slug: "x", schedulingType: "collective" })),
      await patchApiTeamEventType(db, who("cy"), teamId, created.id, { title: "x" }),
      await deleteApiTeamEventType(db, who("cy"), teamId, created.id, NOW),
      await putApiHosts(db, who("cy"), teamId, created.id, { hosts: [] }, NOW),
    ]) {
      expect(failure(result).code).toBe("forbidden");
    }
    expect(data(await listApiTeamEventTypes(db, who("cy"), teamId))).toHaveLength(1);
    expect(data(await getApiTeamEventType(db, who("cy"), teamId, created.id)).id).toBe(created.id);

    expect(failure(await getApiTeamEventType(db, who("eve"), teamId, created.id)).code).toBe("not_found");
    expect(failure(await listApiTeamEventTypes(db, who("eve"), teamId)).code).toBe("not_found");

    const patched = data(await patchApiTeamEventType(db, who("bob"), teamId, created.id, { title: "Renamed" }));
    expect(patched.title).toBe("Renamed");
    expect(patched.hosts).toHaveLength(2);
    expect(data(await deleteApiTeamEventType(db, who("bob"), teamId, created.id, NOW))).toBeNull();
  });

  it("lets a signed-in admin outside the team change its event types, but not an app acting for them", async () => {
    const created = data(await createApiTeamEventType(db, admin, teamId, body({ schedulingType: "round_robin" })));
    expect(data(await patchApiTeamEventType(db, admin, teamId, created.id, { title: "Renamed" })).title).toBe("Renamed");
    const viaApp: TeamActor = { ...admin, viaApp: true };
    expect(failure(await createApiTeamEventType(db, viaApp, teamId, body({ slug: "x", schedulingType: "collective" }))).code).toBe("not_found");
    expect(failure(await patchApiTeamEventType(db, viaApp, teamId, created.id, { title: "x" })).code).toBe("not_found");
    // In the team but not its manager, the app still gets no more than a member.
    await db.insert(membership).values({ teamId, userId: "ada" });
    expect(failure(await patchApiTeamEventType(db, viaApp, teamId, created.id, { title: "x" })).code).toBe("forbidden");
    await manager(db, teamId, "ada");
    expect(data(await patchApiTeamEventType(db, viaApp, teamId, created.id, { title: "Managed" })).title).toBe("Managed");
  });

  it("shows a member of a private team only themselves as a host, and its manager and an admin everyone", async () => {
    const id = await createTeamEventType(db, admin, teamId, "round_robin", form());
    const host = (userId: string) => ({ userId, isFixed: true, weight: 100, priority: 2 });
    await setHosts(db, admin, teamId, id, {
      hosts: [host("bob"), host("cy"), host("dee")],
      roundRobinWindowDays: 30,
    });
    await updateTeam(db, admin, teamId, {
      name: "Acme",
      slug: "acme",
      logoUrl: null,
      brandColor: null,
      isPrivate: true,
    });

    const seen = data(await getApiTeamEventType(db, who("cy"), teamId, id));
    expect(seen.hosts.map((h) => h.userId)).toEqual(["cy"]);
    expect(seen.otherHostCount).toBe(2);
    const all = data(await getApiTeamEventType(db, who("bob"), teamId, id));
    expect(all.hosts.map((h) => h.userId).sort()).toEqual(["bob", "cy", "dee"]);
    expect(data(await getApiTeamEventType(db, admin, teamId, id)).hosts).toHaveLength(3);
  });
});

describe("managed team event types (API-009)", () => {
  const host = (userId: string) => ({ userId, isFixed: false, weight: 7, priority: 0 });
  /** The members with a copy of the template. */
  const copies = async (id: string) =>
    (await db.select({ owner: eventType.ownerUserId }).from(eventType).where(eq(eventType.parentId, id))).map((r) => r.owner).sort();
  const filter = { match: "all" as const, conditions: [{ attributeId: "a1", operator: "in" as const, value: { kind: "options" as const, optionIds: ["o1"] } }] };

  it("reads a managed type's assignee filter and locked fields, and gives other kinds none", async () => {
    const created = data(await createApiTeamEventType(db, who("bob"), teamId, body({ schedulingType: "managed" })));
    await db.update(eventType).set({ lockedFields: ["title"], assignAllTeamMembers: true, assigneeFilter: filter }).where(eq(eventType.id, created.id));

    for (const read of [
      data(await getApiTeamEventType(db, who("bob"), teamId, created.id)),
      data(await listApiTeamEventTypes(db, who("bob"), teamId)).find((v) => v.id === created.id)!,
    ]) {
      expect(read).toMatchObject({ schedulingType: "managed", assignAllTeamMembers: true, assigneeFilter: filter, lockedFields: ["title"] });
      expect(read).not.toHaveProperty("managedSlugTakeover");
    }
    const other = data(await createApiTeamEventType(db, who("bob"), teamId, body({ slug: "rr", schedulingType: "round_robin" })));
    expect(other).toMatchObject({ assigneeFilter: null, lockedFields: [] });
  });

  it("assigns members through the hosts, keeps the locked fields, and turns every team member on and off", async () => {
    const created = data(await createApiTeamEventType(db, who("bob"), teamId, body({ schedulingType: "managed" })));
    await setManaged(db, admin, teamId, created.id, { lockedFields: ["title"], assignees: [], now: NOW });

    const put = data(await putApiHosts(db, who("bob"), teamId, created.id, { hosts: [host("cy"), host("dee")] }, NOW));
    expect(put.hosts.map((h) => h.userId).sort()).toEqual(["cy", "dee"]);
    expect(put).toMatchObject({ assignAllTeamMembers: false, lockedFields: ["title"] });
    expect(await copies(created.id)).toEqual(["cy", "dee"]);

    const members = (await db.select({ userId: membership.userId }).from(membership).where(eq(membership.teamId, teamId))).map((m) => m.userId).sort();
    const all = data(await putApiHosts(db, who("bob"), teamId, created.id, { hosts: [], assignAll: true }, NOW));
    expect(all.assignAllTeamMembers).toBe(true);
    expect(all.hosts.map((h) => h.userId).sort()).toEqual(members);
    expect(await copies(created.id)).toEqual(members);

    // Turning "every team member" off keeps only the members sent, and no filter stays behind.
    await db.update(eventType).set({ assigneeFilter: filter }).where(eq(eventType.id, created.id));
    const off = data(await putApiHosts(db, who("bob"), teamId, created.id, { hosts: [host("dee")], assignAll: false }, NOW));
    expect(off).toMatchObject({ assignAllTeamMembers: false, assigneeFilter: null, lockedFields: ["title"] });
    expect(off.hosts.map((h) => h.userId)).toEqual(["dee"]);
    expect(await copies(created.id)).toEqual(["dee"]);
  });

  it("names each member who already has an event type on the template's address, and changes nothing", async () => {
    const created = data(await createApiTeamEventType(db, who("bob"), teamId, body({ schedulingType: "managed" })));
    data(await putApiHosts(db, who("bob"), teamId, created.id, { hosts: [host("bob")] }, NOW));
    await createEventType(db, "cy", form({ title: "Mine", slug: "intro" }));
    await createEventType(db, "dee", form({ title: "Mine too", slug: "intro" }));

    const result = await putApiHosts(db, who("bob"), teamId, created.id, { hosts: [host("bob"), host("cy"), host("dee")] }, NOW);
    expect(result).toMatchObject({
      ok: false,
      code: "conflict",
      details: [
        { path: "hosts.cy", issue: "Already has an event type at /intro" },
        { path: "hosts.dee", issue: "Already has an event type at /intro" },
      ],
    });
    expect(await copies(created.id)).toEqual(["bob"]);
    expect(data(await getApiTeamEventType(db, who("bob"), teamId, created.id)).hosts.map((h) => h.userId)).toEqual(["bob"]);
  });

  it("lets a plain member read but not assign or see the filter, and keeps another team's manager out", async () => {
    const created = data(await createApiTeamEventType(db, who("bob"), teamId, body({ schedulingType: "managed" })));
    expect(failure(await putApiHosts(db, who("cy"), teamId, created.id, { hosts: [host("cy")] }, NOW)).code).toBe("forbidden");
    // A member with a copy reads the template, but not its filter: members' attributes are for managers.
    data(await putApiHosts(db, who("bob"), teamId, created.id, { hosts: [host("cy")] }, NOW));
    await db.update(eventType).set({ assigneeFilter: filter }).where(eq(eventType.id, created.id));
    expect(data(await getApiTeamEventType(db, who("cy"), teamId, created.id)).assigneeFilter).toBeNull();
    expect(data(await listApiTeamEventTypes(db, who("cy"), teamId)).find((v) => v.id === created.id)?.assigneeFilter).toBeNull();
    expect(data(await getApiTeamEventType(db, who("bob"), teamId, created.id)).assigneeFilter).toEqual(filter);

    const otherTeam = await createTeam(db, "ada", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
    await manager(db, otherTeam, "eve");
    expect(failure(await putApiHosts(db, who("eve"), teamId, created.id, { hosts: [host("eve")] }, NOW)).code).toBe("not_found");
    expect(failure(await putApiHosts(db, who("eve"), otherTeam, created.id, { hosts: [host("eve")] }, NOW)).code).toBe("not_found");
    expect(await copies(created.id)).toEqual(["cy"]);
  });
});

describe("scopes", () => {
  it("keeps event_types:read from writing and from reading a team's hosts", async () => {
    resetApiRates();
    const headers = await apiAuth(db, "ada", ["event_types:read"]);
    const request = new Request("https://cal.test/api/v1/event-types", { headers });
    expect(await authenticate(request, "event_types:read", db, NOW)).not.toBeInstanceOf(Response);
    expect(((await authenticate(request, "event_types:write", db, NOW)) as Response).status).toBe(403);
    expect(((await authenticate(request, "teams:members:read", db, NOW)) as Response).status).toBe(403);
  });
});
