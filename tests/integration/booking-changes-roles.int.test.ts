import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { booking } from "@/db/schema";
import type { BookingActionJobs } from "@/features/api/server/booking-actions";
import { bulkCancel, bulkNoShow, bulkRequestReschedule } from "@/features/bookings/server/bulk";
import { addGuests, changeLocation } from "@/features/bookings/server/edit";
import { createBooking } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createTeamEventType, setHosts } from "@/features/teams/server/event-types";
import { createTeam } from "@/features/teams/server/service";
import type { TeamActor } from "@/features/teams/server/access";
import { createCipher } from "@/lib/crypto/encryption";
import { testDatabase } from "./helpers";
import { booker, code, form, managedWorld, manager, MON, NOW, person } from "./team-fixtures";

/**
 * Who may change a team booking from the Bookings screen (BKG-015, BKG-016): the booking's sheet offers
 * Change location and Add guests, the list's selection Cancel, Ask for new times and Mark no-show. Each guard
 * answered for the roles the screen tells apart: a member who doesn't host it, the team's manager, a manager of
 * another team and an administrator who runs no team. Another organization: `tenant-booking-changes`.
 */
const { db, close } = testDatabase();
afterAll(close);

const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });
const jobs: BookingActionJobs = { bookingProcess: async () => {}, emailSend: async () => {}, noShowChanged: async () => {} };
const as = (id: string, role: "user" | "admin" = "user"): TeamActor => ({ id, role });
const LINK = { kind: "link", value: "https://meet.example.com/new" } as const;
const hook = async () => {};

let upcoming: string;
let past: string;

beforeEach(async () => {
  const teamId = await managedWorld(db);
  // "hal" manages another team; "gus" is an administrator in no team.
  await person(db, "hal", "Hal");
  await person(db, "gus", "Gus", { role: "admin" });
  const other = await createTeam(db, "hal", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
  await manager(db, other, "hal");
  const rr = await createTeamEventType(db, as("ada"), teamId, "round_robin", form({ slug: "rr-cy" }));
  await setHosts(db, as("ada"), teamId, rr, { hosts: [{ userId: "cy", isFixed: false, weight: 100, priority: 2 }], roundRobinWindowDays: 30 });
  const t = (await resolveBookingTarget(db, { team: "acme", slug: "rr-cy" }))!;
  const book = async (start: number, n: number) => {
    const made = await createBooking(db, { host: t.host, hosts: t.hosts, hostsLabel: t.displayName, eventType: t.eventType, start, durationMin: 30, booker: booker(n), guests: [], now: NOW });
    // The emailed link to pick a new time carries the booking's manage token, kept sealed.
    await db.update(booking).set({ manageTokenSealed: cipher.encrypt(made.token, made.booking.id) }).where(eq(booking.id, made.booking.id));
    return made.booking.id;
  };
  upcoming = await book(MON("13:00"), 1);
  past = await book(MON("14:00"), 2);
});

const AFTER = MON("20:00");

async function answers(actor: TeamActor) {
  const one = async (p: Promise<{ ok: boolean; code?: string }[]>) => {
    const [r] = await p;
    return r.ok ? "OK" : (r.code ?? "?");
  };
  return {
    location: await code(changeLocation(db, { actorId: actor, bookingId: upcoming, location: LINK, now: NOW, jitsiBaseUrl: "https://meet.jit.si", onCommit: hook })),
    guests: await code(addGuests(db, { actorId: actor, bookingId: upcoming, emails: [`g-${actor.id}@example.com`], now: NOW, onCommit: hook })),
    reschedule: await one(bulkRequestReschedule(db, cipher, jobs, { actorId: actor.id, bookingIds: [upcoming], now: NOW, appUrl: "https://cal.example.com" })),
    noShow: await one(bulkNoShow(db, jobs, { actorId: actor.id, bookingIds: [past], who: "host", noShow: true, now: AFTER })),
    cancel: await one(bulkCancel(db, jobs, { actorId: actor, bookingIds: [upcoming], now: NOW })),
  };
}

describe("changing a team booking from Bookings, by role", () => {
  it("lets its host do everything", async () => {
    expect(await answers(as("cy"))).toEqual({ location: "OK", guests: "OK", reschedule: "OK", noShow: "OK", cancel: "OK" });
  });

  it("gives the team's manager the edits and cancel, not the host's new time or no-show", async () => {
    expect(await answers(as("bob"))).toEqual({ location: "OK", guests: "OK", reschedule: "NOT_FOUND", noShow: "NOT_FOUND", cancel: "OK" });
  });

  it("gives an administrator who runs no team what the team's manager gets", async () => {
    expect(await answers(as("gus", "admin"))).toEqual({ location: "OK", guests: "OK", reschedule: "NOT_FOUND", noShow: "NOT_FOUND", cancel: "OK" });
  });

  it("refuses a member who doesn't host it and a manager of another team as for no such booking", async () => {
    const none = { location: "NOT_FOUND", guests: "NOT_FOUND", reschedule: "NOT_FOUND", noShow: "NOT_FOUND", cancel: "NOT_FOUND" };
    expect(await answers(as("dee"))).toEqual(none);
    expect(await answers(as("hal"))).toEqual(none);
  });
});
