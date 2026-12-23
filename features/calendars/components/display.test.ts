import { describe, expect, it } from "vitest";
import type { ConnectionView } from "../server/connections";
import { translator } from "@/lib/i18n/translator";
import { accountDisplay, calendarName, calendarsSummary, connectionKind, type FeedName } from "./display";

/** The real catalog's feed name, so a German regression shows here. */
const feedNameIn = (locale: "en" | "de"): FeedName => (host) => translator(locale, "settings")("accounts.feedName", { host });
const en = feedNameIn("en");

type Cal = ConnectionView["calendars"][number];
const cal = (over: Partial<Cal> = {}): Cal => ({
  id: "c1",
  name: "Work",
  color: null,
  readOnly: false,
  checkConflicts: true,
  isDestination: false,
  ...over,
});
const conn = (over: Partial<ConnectionView> = {}): ConnectionView => ({
  id: "k1",
  provider: "caldav",
  providerName: "CalDAV (iCloud, Fastmail, Nextcloud…)",
  label: "erin@caldav.icloud.com · 1a2b3c4d",
  viaSignIn: false,
  delegated: false,
  invalid: false,
  lastError: null,
  unreadable: false,
  calendars: [],
  ...over,
});

describe("accountDisplay", () => {
  it("names well-known CalDAV hosts and drops the label hash", () => {
    expect(accountDisplay(en, conn())).toEqual({ title: "iCloud", subtitle: "erin", via: "caldav", mark: "iC" });
    expect(accountDisplay(en, conn({ label: "me@cloud.nextcloud.example.org · 0f0f0f0f" })).title).toBe("Nextcloud");
  });

  it("says that calendars from the sign-in provider come from signing in (INT-017)", () => {
    const fromSignIn = conn({ provider: "oidc_caldav", providerName: "Acme ID calendar", viaSignIn: true, label: "erin@acme.test" });
    expect(accountDisplay(en, fromSignIn)).toEqual({ title: "Acme ID calendar", subtitle: "erin@acme.test", via: "signIn", mark: "Ac" });
  });

  it("falls back to the host for other CalDAV servers", () => {
    expect(accountDisplay(en, conn({ label: "host@localhost:5232 · 00000000" }))).toEqual({ title: "localhost:5232", subtitle: "host", via: "caldav", mark: "Dv" });
  });

  it("titles a feed with its calendar name and keeps the host as subtitle", () => {
    const feed = conn({ provider: "ics_feed", providerName: "ICS feed (read-only)", label: "example.org · abcdef12", calendars: [cal({ name: "example.org (read-only feed)" })] });
    expect(accountDisplay(en, feed)).toEqual({ title: "example.org (read-only feed)", subtitle: "example.org", via: null, mark: "" });
    expect(accountDisplay(feedNameIn("de"), feed).title).toBe("example.org (Feed, schreibgeschützt)");
  });

  it("uses the provider name for OAuth accounts", () => {
    expect(accountDisplay(en, conn({ provider: "google", providerName: "Google Calendar", label: "erin@gmail.com" }))).toEqual({
      title: "Google Calendar",
      subtitle: "erin@gmail.com",
      via: null,
      mark: "G",
    });
  });
});

describe("calendarsSummary", () => {
  it("counts checked calendars on working connections and finds the destination", () => {
    const summary = calendarsSummary(en, [
      conn({ calendars: [cal({ id: "a", isDestination: true }), cal({ id: "b", name: "Personal" }), cal({ id: "c", checkConflicts: false })] }),
      conn({ id: "k2", invalid: true, calendars: [cal({ id: "d", name: "Studio" })] }),
    ]);
    expect(summary).toEqual({ checked: 2, destination: { calendar: "Work", account: "iCloud" }, connections: 2, needsAttention: 1 });
  });

  it("reports no destination when none is set", () => {
    expect(calendarsSummary(en, [])).toEqual({ checked: 0, destination: null, connections: 0, needsAttention: 0 });
  });
});

describe("calendarName", () => {
  it("says a feed's stored name in the reader's language and leaves other names alone", () => {
    expect(calendarName(feedNameIn("de"), "example.org (read-only feed)")).toBe("example.org (Feed, schreibgeschützt)");
    expect(calendarName(en, "example.org (read-only feed)")).toBe("example.org (read-only feed)");
    expect(calendarName(feedNameIn("de"), "Work")).toBe("Work");
    expect(calendarName(feedNameIn("de"), "Notes (read-only feed) old")).toBe("Notes (read-only feed) old");
  });

  it("names a feed destination in the summary through the same helper", () => {
    const summary = calendarsSummary(feedNameIn("de"), [conn({ provider: "ics_feed", label: "example.org", calendars: [cal({ name: "example.org (read-only feed)", isDestination: true })] })]);
    expect(summary.destination).toEqual({ calendar: "example.org (Feed, schreibgeschützt)", account: "example.org (Feed, schreibgeschützt)" });
  });
});

describe("connectionKind", () => {
  it("names how a connection is made, for the attention banner", () => {
    expect(connectionKind(conn())).toBe("caldav");
    expect(connectionKind(conn({ provider: "ics_feed" }))).toBe("feed");
    expect(connectionKind(conn({ viaSignIn: true }))).toBe("signIn");
    expect(connectionKind(conn({ provider: "google" }))).toBe("account");
    expect(connectionKind(conn({ provider: "google", delegated: true }))).toBe("organization");
  });

  it("says a connection an admin's delegation made was made by the organization (INT-020)", () => {
    expect(accountDisplay(feedNameIn("en"), conn({ provider: "google", providerName: "Google Calendar", label: "ada@example.com", delegated: true }))).toEqual({
      title: "Google Calendar",
      subtitle: "ada@example.com",
      via: "organization",
      mark: "G",
    });
  });
});
