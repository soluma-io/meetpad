import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** One request's `cache`: outside a server render React's own runs the function every time. */
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: <A, R>(fn: (arg: A) => R) => {
    const seen = new Map<A, R>();
    return (arg: A) => {
      if (!seen.has(arg)) seen.set(arg, fn(arg));
      return seen.get(arg)!;
    };
  },
}));
vi.mock("server-only", () => ({}));
const count = vi.hoisted(() => vi.fn(async (_db: unknown, userId: string) => (userId === "ada" ? 2 : 0)));
vi.mock("./connections", () => ({ countCalendarsNeedingAttention: count }));
// A new object each time: the answer is kept by person, not by database handle.
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));

beforeEach(() => {
  vi.resetModules();
  count.mockClear();
});

describe("the calendars to connect again", () => {
  it("are read once per request and person", async () => {
    const { calendarsToReconnect } = await import("./reconnect");
    expect([await calendarsToReconnect("ada"), await calendarsToReconnect("ada"), await calendarsToReconnect("mo")]).toEqual([2, 2, 0]);
    expect(count).toHaveBeenCalledTimes(2);
  });

  it("are read that way by both who show them: the sidebar and the tab row", () => {
    for (const file of ["app/(dashboard)/layout.tsx", "features/schedules/components/availability-views.tsx"]) {
      const source = readFileSync(path.join(process.cwd(), file), "utf8");
      expect(source, file).toContain("calendarsToReconnect(user.id)");
      expect(source, file).not.toContain("countCalendarsNeedingAttention");
    }
  });
});
