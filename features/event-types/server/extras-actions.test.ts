import { beforeEach, describe, expect, it, vi } from "vitest";

const owner = { id: "host1", timeZone: "UTC" };
const created: (Date | null)[] = [];

vi.mock("@/lib/auth/session", () => ({ requireUser: async () => owner }));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({}) }));
vi.mock("@/lib/crypto/encryption", () => ({ cipherFromEnv: () => ({}) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./private-links", () => ({
  createPrivateLink: async (_db: unknown, _cipher: unknown, _user: string, _et: string, expiresAt: Date | null) => {
    created.push(expiresAt);
    return "token";
  },
  deletePrivateLink: async () => {},
}));

const { createPrivateLinkAction } = await import("./extras-actions");
const { privateLinkItem } = await import("../private-link-days");

const pick = async (day: string) => {
  const form = new FormData();
  form.set("expiresAt", day);
  return createPrivateLinkAction("et1", { status: "idle" }, form);
};

/** The link as the owner's list shows it at `now`. */
const listed = (expiresAt: Date, now: string) =>
  privateLinkItem({ id: "l1", token: "t", expiresAt, usedAt: null }, { url: "https://cal.test/x?link=t", now: Date.parse(now), timeZone: owner.timeZone });

describe("the expiry an owner picks for a single-use link", () => {
  beforeEach(() => {
    created.length = 0;
  });

  it("is the day the list shows, and the link stops at its end where the owner is (west, late evening)", async () => {
    owner.timeZone = "America/Los_Angeles";
    expect((await pick("2026-12-31")).status).toBe("success");
    const [expiresAt] = created;
    // 22:00 on Dec 31 in Los Angeles: listed as Dec 31 and still working.
    expect(listed(expiresAt!, "2027-01-01T06:00:00Z")).toMatchObject({ expires: "2026-12-31", status: "active" });
    // 00:00:30 on Jan 1 there: expired.
    expect(listed(expiresAt!, "2027-01-01T08:00:30Z")).toMatchObject({ expires: "2026-12-31", status: "expired" });
  });

  it("is the day the list shows, and the link stops at its end where the owner is (east, early morning)", async () => {
    owner.timeZone = "Asia/Tokyo";
    await pick("2026-12-31");
    const [expiresAt] = created;
    expect(listed(expiresAt!, "2026-12-31T14:00:00Z")).toMatchObject({ expires: "2026-12-31", status: "active" });
    // 07:00 on Jan 1 in Tokyo, still Dec 31 in UTC: the owner's day is over.
    expect(listed(expiresAt!, "2026-12-31T22:00:00Z")).toMatchObject({ expires: "2026-12-31", status: "expired" });
  });

  it("refuses a day that doesn't exist and stores none for no day", async () => {
    owner.timeZone = "UTC";
    expect(await pick("2026-02-31")).toMatchObject({ status: "error" });
    expect(created).toEqual([]);
    expect((await pick("")).status).toBe("success");
    expect(created).toEqual([null]);
  });
});
