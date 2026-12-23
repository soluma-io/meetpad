import { describe, expect, it } from "vitest";
import { createFakeCaldav } from "@/tests/integration/fakes/caldav";
import { caldavCalendar } from "./caldav";
import { IntegrationError } from "./errors";
import type { FetchLike } from "./types";

const ORIGIN = "https://dav.example.test";
const credential = { serverUrl: `${ORIGIN}/dav/cal/`, username: "ada", password: "app-password" };

/**
 * A server that takes Digest only (Baïkal's default): a request not signed with Digest gets a Digest challenge, a
 * signed one is checked by `accepts`. `stale` answers the first signed request with an expired nonce.
 */
function digestOnly(options: { accepts: boolean; stale?: boolean }) {
  const dav = createFakeCaldav({ origin: ORIGIN, user: "ada", calendars: [{ slug: "work", name: "Work" }], authorize: (a) => a === "signed" });
  const asked: string[] = [];
  let stale = options.stale ?? false;
  const challenge = (extra = "") => new Response(null, { status: 401, headers: { "www-authenticate": `Digest realm="dav", nonce="n1", qop="auth", algorithm=MD5${extra}` } });
  const fetch: FetchLike = async (url, init) => {
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    asked.push(authorization.split(" ")[0] || "none");
    if (!authorization.startsWith("Digest ")) return challenge();
    if (stale) {
      stale = false;
      return challenge(', stale="true"');
    }
    if (!options.accepts || !authorization.includes('username="ada"')) return challenge();
    return dav.fetch(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: "signed" } });
  };
  return { fetch, asked };
}

const list = (fetch: FetchLike) => caldavCalendar.listCalendars({ credential, fetch, saveCredential: async () => undefined });

describe("CalDAV adapter: a server that takes Digest only", () => {
  it("signs in with Digest when the server asks for it", async () => {
    const server = digestOnly({ accepts: true });
    expect((await list(server.fetch)).map((c) => c.name)).toEqual(["Work"]);
    expect(server.asked.slice(0, 2)).toEqual(["Basic", "Digest"]);
  });

  it("signs again when the server's nonce has expired", async () => {
    const server = digestOnly({ accepts: true, stale: true });
    expect((await list(server.fetch)).map((c) => c.name)).toEqual(["Work"]);
  });

  it("takes a refused Digest sign-in as a lost sign-in, and asks no further", async () => {
    const server = digestOnly({ accepts: false });
    const error = await list(server.fetch).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IntegrationError);
    expect((error as IntegrationError).kind).toBe("auth");
    // The well-known address's challenge and refused answer, then the server's own, signed with Digest at once.
    expect(server.asked).toEqual(["Basic", "Digest", "Digest"]);
  });
});
