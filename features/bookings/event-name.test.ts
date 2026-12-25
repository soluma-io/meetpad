import { describe, expect, it } from "vitest";
import { translator } from "@/lib/i18n/translator";
import { type BookingsT, madeTitle, reasonIn, SYSTEM_REASONS, systemReason, titleIn, withReason } from "./event-name";

const en = translator("en", "bookings") as unknown as BookingsT;
const de = translator("de", "bookings") as unknown as BookingsT;
const values = { event: "Intro call", host: "Ada Host", attendee: "Lena Fischer", location: "Berlin" };

describe("madeTitle", () => {
  it("stores today's English and keeps the parts of the default", () => {
    expect(madeTitle(null, values)).toEqual({
      title: "Intro call between Ada Host and Lena Fischer",
      made: { kind: "between", event: "Intro call", host: "Ada Host", attendee: "Lena Fischer" },
    });
  });

  it("an owner's own pattern is theirs: no parts", () => {
    expect(madeTitle("{event} · {attendee} @ {location}", values)).toEqual({ title: "Intro call · Lena Fischer @ Berlin", made: null });
    // Even one that reads like the default.
    expect(madeTitle("{event} between {host} and {attendee}", values).made).toBeNull();
  });

  it("seated: the default and a pattern naming an attendee become '{event} with {host}'; another pattern stays", () => {
    expect(madeTitle(null, values, { seated: true })).toEqual({ title: "Intro call with Ada Host", made: { kind: "with", event: "Intro call", host: "Ada Host" } });
    expect(madeTitle("{attendee} meets {host}", values, { seated: true })).toEqual({ title: "Intro call with Ada Host", made: { kind: "with", event: "Intro call", host: "Ada Host" } });
    expect(madeTitle("{event} ({host})", values, { seated: true })).toEqual({ title: "Intro call (Ada Host)", made: null });
  });

  it("the seated default is stored as before: spaces folded, at most 300 characters", () => {
    expect(madeTitle(null, { ...values, event: "Big   room" }, { seated: true }).title).toBe("Big room with Ada Host");
    expect(madeTitle(null, { ...values, event: "x".repeat(400) }, { seated: true }).title).toHaveLength(300);
  });
});

describe("titleIn", () => {
  const made = madeTitle(null, values);
  const row = { title: made.title, wording: { title: made.made! } };

  it("words the app's title in each reader's language", () => {
    expect(titleIn(row, en)).toBe("Intro call between Ada Host and Lena Fischer");
    expect(titleIn(row, de)).toBe("Intro call zwischen Ada Host und Lena Fischer");
    const seated = madeTitle(null, values, { seated: true });
    expect(titleIn({ title: seated.title, wording: { title: seated.made! } }, de)).toBe("Intro call mit Ada Host");
  });

  it("the English catalog says exactly what is stored", () => {
    for (const [v, seated] of [[values, false], [values, true], [{ ...values, event: "Big   room" }, true], [{ ...values, host: "x".repeat(400) }, true]] as const) {
      const m = madeTitle(null, v, { seated });
      expect(titleIn({ title: "", wording: { title: m.made! } }, en)).toBe(m.title);
    }
  });

  it("a title without parts (an owner's pattern, a booking from before 0.56.0) reads as stored", () => {
    expect(titleIn({ title: "Intro call between Ada Host and Lena Fischer", wording: null }, de)).toBe("Intro call between Ada Host and Lena Fischer");
    expect(titleIn({ title: "Mein Termin", wording: { reason: "host_removed" } }, en)).toBe("Mein Termin");
  });
});

describe("reasonIn", () => {
  it("words the app's own reasons, and keeps the English on the row for the API", () => {
    const removed = { cancellationReason: SYSTEM_REASONS.host_removed, cancelledBy: "host", wording: withReason(null, "host_removed") };
    expect(reasonIn(removed, de)).toBe("Der Gastgeber ist nicht mehr verfügbar.");
    expect(reasonIn(removed, en)).toBe("The host is no longer available.");
    const deleted = { cancellationReason: SYSTEM_REASONS.account_deleted, cancelledBy: "system", wording: withReason({ title: { kind: "with", event: "E", host: "H" } }, "account_deleted") };
    expect(reasonIn(deleted, de)).toBe("Der Gastgeber hat sein Konto gelöscht.");
    expect(deleted.wording.title).toEqual({ kind: "with", event: "E", host: "H" });
  });

  it("a person's words are theirs, also when they match the app's", () => {
    expect(reasonIn({ cancellationReason: "Bin krank.", cancelledBy: "attendee", wording: null }, en)).toBe("Bin krank.");
    // A host who typed the removal words, or a booking from before 0.56.0: as stored.
    expect(reasonIn({ cancellationReason: SYSTEM_REASONS.host_removed, cancelledBy: "host", wording: null }, de)).toBe("The host is no longer available.");
    expect(reasonIn({ cancellationReason: null, cancelledBy: "system", wording: null }, de)).toBeNull();
  });

  it("before 0.56.0 the account-deletion reason is still known: only the system cancels as the system", () => {
    const old = { cancellationReason: SYSTEM_REASONS.account_deleted, cancelledBy: "system", wording: null };
    expect(systemReason(old)).toBe("account_deleted");
    expect(reasonIn(old, de)).toBe("Der Gastgeber hat sein Konto gelöscht.");
    expect(systemReason({ ...old, cancelledBy: "host" })).toBeNull();
  });

  it("the English catalog says exactly what is stored", () => {
    for (const key of ["account_deleted", "host_removed"] as const) {
      expect(reasonIn({ cancellationReason: null, cancelledBy: "system", wording: { reason: key } }, en)).toBe(SYSTEM_REASONS[key]);
    }
  });
});
