import { afterEach, describe, expect, it, vi } from "vitest";
import type { DbOrTx } from "@/db/client";

const tenant = vi.hoisted(() => ({ current: "default" as string | undefined }));
vi.mock("@/db/tenant", () => ({ currentOrganization: async () => tenant.current }));

const { hostedOrganizationName } = await import("./status");

/** A database holding one organization row, that records whether it was asked. */
function fakeDb(name: string) {
  const asked: string[] = [];
  const db = { select: () => ({ from: () => ({ where: async () => (asked.push("organization"), [{ name }]) }) }) };
  return { db: db as unknown as DbOrTx, asked };
}

describe("hostedOrganizationName", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("names a hosted organization, one of the server's several", async () => {
    vi.stubEnv("MULTI_TENANT", "true");
    tenant.current = "org_robin";
    expect(await hostedOrganizationName(fakeDb("Robin Studio").db)).toBe("Robin Studio");
  });

  it("is null where the organization is the server: a server with one, or a server's own", async () => {
    vi.stubEnv("MULTI_TENANT", "false");
    tenant.current = "default";
    const one = fakeDb("Default");
    expect(await hostedOrganizationName(one.db)).toBeNull();
    vi.stubEnv("MULTI_TENANT", "true");
    expect(await hostedOrganizationName(one.db)).toBeNull();
    expect(one.asked).toEqual([]);
  });
});
