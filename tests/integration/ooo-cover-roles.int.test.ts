import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { membership, outOfOffice, team, user } from "@/db/schema";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { forwardFor } from "@/features/out-of-office/server/forward";
import { createOoo, forwardCandidates, updateOoo } from "@/features/out-of-office/server/service";
import { patchApiOoo } from "@/features/api/server/ooo";
import { createTeam } from "@/features/teams/server/service";
import { testDatabase } from "./helpers";
import { code, managedWorld, manager, MON, NOW, person } from "./team-fixtures";

/**
 * Time off's "Send people to" (AVL-009) for the roles the sheet tells apart: the member, a manager of the
 * member's team, a manager of another team and an administrator who runs no team. Who may be named, who the
 * sheet offers, and what the booking page then shows a booker. Another organization: `tenant-out-of-office`.
 */
const { db, close } = testDatabase();
afterAll(close);

vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));

const ooo = (patch: Record<string, unknown> = {}) => oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-05", ...patch });
const clock = { now: NOW };
const names = async (subject: string, viewer?: string) => (await forwardCandidates(db, subject, viewer)).map((c) => c.id).toSorted();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await managedWorld(db); // ada, bob manage acme; cy, dee members; eve outside
  await person(db, "hal", "Hal");
  await person(db, "gus", "Gus", { role: "admin" });
  await person(db, "sid", "Sid");
  const other = await createTeam(db, "hal", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
  await manager(db, other, "hal");
  // cy is also in a second team, with sid, that nobody of acme runs.
  const side = await createTeam(db, "sid", { name: "Side", slug: "side", logoUrl: null, brandColor: null });
  await db.insert(membership).values([{ teamId: side, userId: "sid" }, { teamId: side, userId: "cy" }]);
});
afterEach(() => vi.useRealTimers());

describe("who may be named to cover", () => {
  it("is a teammate who can still be booked: a disabled one is refused", async () => {
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "dee"));
    expect(await code(createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee" }), clock))).toBe("BAD_FORWARD");
    expect(await code(createOoo(db, "ada", "cy", ooo({ forwardToUserId: "dee" }), clock))).toBe("BAD_FORWARD");
    expect(await code(createOoo(db, "cy", "cy", ooo({ forwardToUserId: "eve" }), clock))).toBe("BAD_FORWARD");
    expect(await code(createOoo(db, "cy", "cy", ooo({ forwardToUserId: "cy" }), clock))).toBe("BAD_FORWARD");
    expect(await code(createOoo(db, "cy", "cy", ooo({ forwardToUserId: "bob" }), clock))).toBe("OK");
  });

  it("refuses a teammate disabled since on any later save, until another is picked", async () => {
    const id = await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee", notes: "Trip" }), clock);
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "dee"));
    expect(await code(updateOoo(db, "cy", id, ooo({ forwardToUserId: "dee", notes: "Trip, back Tuesday" }), clock))).toBe("BAD_FORWARD");
    expect(await code(updateOoo(db, "cy", id, ooo({ forwardToUserId: "bob" }), clock))).toBe("OK");
    expect(await code(updateOoo(db, "cy", id, ooo({ forwardToUserId: "dee" }), clock))).toBe("BAD_FORWARD");
    const [row] = await db.select({ to: outOfOffice.forwardToUserId }).from(outOfOffice).where(eq(outOfOffice.id, id));
    expect(row?.to).toBe("bob");
  });

  it("is set by the member and their team's manager; another team's manager and an administrator in no team are refused", async () => {
    expect(await code(createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee" }), clock))).toBe("OK");
    expect(await code(createOoo(db, "ada", "dee", ooo({ forwardToUserId: "cy" }), clock))).toBe("OK");
    expect(await code(createOoo(db, "hal", "bob", ooo({ forwardToUserId: "ada" }), clock))).toBe("NOT_FOUND");
    expect(await code(createOoo(db, "gus", "bob", ooo({ forwardToUserId: "ada" }), clock))).toBe("NOT_FOUND");
    // A fellow member is no manager: they see the team but may not mark someone's days.
    expect(await code(createOoo(db, "dee", "bob", ooo({ forwardToUserId: "ada" }), clock))).toBe("FORBIDDEN");
  });
});

describe("who the sheet offers", () => {
  it("offers the member every teammate who can be booked", async () => {
    expect(await names("cy")).toEqual(["ada", "bob", "dee", "sid"]);
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "dee"));
    expect(await names("cy")).toEqual(["ada", "bob", "sid"]);
  });

  it("offers a manager only the people of the teams they run: none of the member's other teams", async () => {
    expect(await names("cy", "ada")).toEqual(["ada", "bob", "dee"]);
    // Every name offered is one the server accepts.
    for (const [i, id] of (await names("cy", "ada")).entries()) {
      const day = `2026-10-0${5 + i}`;
      expect(await code(createOoo(db, "ada", "cy", ooo({ startDate: day, endDate: day, forwardToUserId: id }), clock))).toBe("OK");
    }
  });

  it("offers nobody to another team's manager, an administrator in no team, or someone in no team", async () => {
    expect(await names("cy", "hal")).toEqual([]);
    expect(await names("cy", "gus")).toEqual([]);
    expect(await names("eve")).toEqual([]);
    expect(await names("gus")).toEqual([]);
  });
});

describe("a private team (TEAM-021)", () => {
  // Side turns private: its members can't see who else is in it, so they are neither offered nor accepted.
  beforeEach(async () => {
    await db.update(team).set({ isPrivate: true }).where(eq(team.slug, "side"));
  });

  it("offers a plain member none of its people, and refuses naming them", async () => {
    expect(await names("cy")).not.toContain("sid");
    expect(await code(createOoo(db, "cy", "cy", ooo({ forwardToUserId: "sid" }), clock))).toBe("BAD_FORWARD");
  });

  it("offers and accepts them for the team's own manager, who sees its people", async () => {
    await db.update(membership).set({ isManager: true }).where(eq(membership.userId, "sid"));
    expect(await names("sid")).toContain("cy");
    expect(await code(createOoo(db, "sid", "sid", ooo({ forwardToUserId: "cy" }), clock))).toBe("OK");
  });
});

describe("what a booker sees", () => {
  it("is when the host is back and who covers: never the reason or the note", async () => {
    await createOoo(db, "cy", "cy", ooo({ reason: "sick", notes: "Private: clinic on Monday", forwardToUserId: "dee" }), clock);
    const notice = await forwardFor(db, "cy", "own", MON("12:00"));
    expect(notice).toEqual({ until: Date.parse("2026-10-06T00:00:00Z"), to: { name: "Dee", href: "/dee" } });
    expect(JSON.stringify(notice)).not.toMatch(/clinic|sick/);
  });
});

describe("a cover who no longer shares a team with the host", () => {
  it("is no longer shown once they leave the team, by the picker's rule", async () => {
    await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee" }), clock);
    expect((await forwardFor(db, "cy", "own", MON("12:00")))?.to.name).toBe("Dee");
    await db.delete(membership).where(eq(membership.userId, "dee"));
    expect(await forwardFor(db, "cy", "own", MON("12:00"))).toBeNull();
  });

  it("is not shown once the only team they share turns private for a host who is a plain member there", async () => {
    await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "sid" }), clock);
    expect((await forwardFor(db, "cy", null, MON("12:00")))?.to).toEqual({ name: "Sid", href: "/sid" });
    await db.update(team).set({ isPrivate: true }).where(eq(team.slug, "side"));
    expect(await forwardFor(db, "cy", null, MON("12:00"))).toBeNull();
  });
});

describe("a manager changing a member's entry", () => {
  it("keeps the member's own cover sent back as it is, from a team the manager doesn't run; naming that person anew stays refused", async () => {
    const id = await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "sid" }), clock);
    expect(await code(updateOoo(db, "ada", id, ooo({ endDate: "2026-10-06", forwardToUserId: "sid" }), clock))).toBe("OK");
    const [row] = await db.select().from(outOfOffice).where(eq(outOfOffice.id, id));
    expect(row.forwardToUserId).toBe("sid");
    // Through the API alike.
    expect(await patchApiOoo(db, "ada", id, { forwardToUserId: "sid", notes: "Longer" }, NOW)).toMatchObject({ ok: true });
    // Kept only while the member could still name them: once sid is disabled, sending them back is refused.
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "sid"));
    expect(await code(updateOoo(db, "ada", id, ooo({ endDate: "2026-10-07", forwardToUserId: "sid" }), clock))).toBe("BAD_FORWARD");
    // Another entry of cy's naming sid is the manager's own choice: refused as before.
    await db.update(user).set({ disabledAt: null }).where(eq(user.id, "sid"));
    const other = await createOoo(db, "ada", "cy", ooo({ startDate: "2026-10-12", endDate: "2026-10-12" }), clock);
    expect(await code(updateOoo(db, "ada", other, ooo({ startDate: "2026-10-12", endDate: "2026-10-12", forwardToUserId: "sid" }), clock))).toBe("BAD_FORWARD");
  });
});

describe("the API and the stored cover", () => {
  it("saves a change that leaves the cover alone after the cover was disabled, and keeps the cover", async () => {
    const id = await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee", notes: "Trip" }), clock);
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "dee"));
    const changed = await patchApiOoo(db, "cy", id, { notes: "Trip, back Tuesday" }, NOW);
    expect(changed).toMatchObject({ ok: true, data: { notes: "Trip, back Tuesday", forwardToUserId: "dee" } });
    // The booking page still says nothing about a cover who can't be booked.
    expect(await forwardFor(db, "cy", "own", MON("12:00"))).toBeNull();
  });

  it("says the cover is the problem when the change names one who can't be named", async () => {
    const id = await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee" }), clock);
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "dee"));
    const refused = await patchApiOoo(db, "cy", id, { forwardToUserId: "dee", notes: "Back Tuesday" }, NOW);
    expect(refused).toMatchObject({ ok: false, details: [{ path: "forwardToUserId" }] });
  });

  it("answers alike for a stranger, an id nobody has, a disabled teammate and someone of a team the manager doesn't run", async () => {
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "dee"));
    const id = await createOoo(db, "ada", "cy", ooo(), clock);
    const answers = [];
    for (const to of ["eve", "nobody-has-this-id", "dee", "sid", "hal"]) answers.push(await patchApiOoo(db, "ada", id, { forwardToUserId: to }, NOW));
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]).toMatchObject({ ok: false });
    // The same rule as the sheet's picker: what the manager is offered is what the server takes.
    expect(await names("cy", "ada")).not.toContain("sid");
    expect(await code(createOoo(db, "ada", "cy", ooo({ startDate: "2026-10-06", endDate: "2026-10-06", forwardToUserId: "sid" }), clock))).toBe("BAD_FORWARD");
  });
});
