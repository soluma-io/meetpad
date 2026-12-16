import { describe, expect, it } from "vitest";
import { isAllowedDomain, WindowLimiter } from "./allowed";

const deps = (hosts: Record<string, string>, serving: string[] = Object.values(hosts)) => {
  const asked: string[] = [];
  return {
    asked,
    deps: {
      organizationFor: async (host: string) => (asked.push(host), hosts[host] ?? null),
      isServing: async (id: string) => serving.includes(id),
    },
  };
};

describe("isAllowedDomain", () => {
  it("allows a host that serves an active organization", async () => {
    const { deps: d } = deps({ "book.acme.example": "acme" });
    expect(await isAllowedDomain("book.acme.example", d)).toBe(true);
  });

  it("refuses unknown hosts and organizations that are not active", async () => {
    const { deps: d } = deps({ "book.acme.example": "acme" }, []);
    expect(await isAllowedDomain("book.acme.example", d)).toBe(false);
    expect(await isAllowedDomain("other.example", d)).toBe(false);
  });

  it("allows the host people sign up on, which serves no organization", async () => {
    const { deps: d, asked } = deps({});
    expect(await isAllowedDomain("app.meetpad.test", { ...d, frontDoor: "app.meetpad.test" })).toBe(true);
    expect(await isAllowedDomain("app.meetpad.test", { ...d, frontDoor: null })).toBe(false);
    expect(await isAllowedDomain("x.app.meetpad.test", { ...d, frontDoor: "app.meetpad.test" })).toBe(false);
    expect(asked).toEqual(["app.meetpad.test", "x.app.meetpad.test"]);
  });

  it("refuses what isn't exactly a host name, without a lookup", async () => {
    const { deps: d, asked } = deps({ "book.acme.example": "acme" });
    for (const value of [null, "", "book.acme.example:443", "book.acme.example.", "https://book.acme.example", "a".repeat(254), "[::1]", "a b.example"]) {
      expect(await isAllowedDomain(value, d), String(value)).toBe(false);
    }
    expect(asked).toEqual([]);
  });

  it("takes a host in any case, as the proxy may send it", async () => {
    const { deps: d } = deps({ "book.acme.example": "acme" });
    expect(await isAllowedDomain("Book.Acme.Example", d)).toBe(true);
  });
});

describe("WindowLimiter", () => {
  it("counts per key in a fixed window", () => {
    const limiter = new WindowLimiter({ windowMs: 1_000, max: 2 });
    expect([limiter.hit("a", 0), limiter.hit("a", 10), limiter.hit("a", 20)]).toEqual([false, false, true]);
    expect(limiter.hit("b", 20)).toBe(false);
    expect(limiter.hit("a", 1_000)).toBe(false);
  });

  it("forgets every key when it holds too many", () => {
    const limiter = new WindowLimiter({ windowMs: 1_000, max: 1 }, 2);
    limiter.hit("a", 0);
    limiter.hit("b", 0);
    limiter.hit("c", 0); // clears a and b
    expect(limiter.hit("a", 0)).toBe(false);
  });
});
