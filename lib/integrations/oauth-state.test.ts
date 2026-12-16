import { describe, expect, it } from "vitest";
import { createCipher } from "@/lib/crypto/encryption";
import { checkOAuthState, oauthCookieFrom, openReturnState, sealOAuthState, sealReturnState } from "./oauth-state";

const cipher = createCipher({ current: Buffer.alloc(32, 3).toString("base64") });
const state = { state: "s".repeat(22), verifier: "v".repeat(43), provider: "google", userId: "u1", expiresAt: 10_000 };
const expected = { state: state.state, provider: "google", userId: "u1", now: 5_000 };

describe("OAuth state cookie", () => {
  it("accepts the matching state for the same user and provider", () => {
    expect(checkOAuthState(cipher, sealOAuthState(cipher, state), expected)).toEqual({ ok: true, state });
  });

  it.each([
    ["a different state (CSRF)", { state: "x".repeat(22) }],
    ["another provider", { provider: "microsoft" }],
    ["another signed-in user", { userId: "u2" }],
    ["no state parameter", { state: null }],
  ])("rejects %s", (_label, patch) => {
    expect(checkOAuthState(cipher, sealOAuthState(cipher, state), { ...expected, ...patch })).toEqual({ ok: false, reason: "mismatch" });
  });

  it("rejects expired, missing and tampered cookies", () => {
    expect(checkOAuthState(cipher, sealOAuthState(cipher, state), { ...expected, now: 20_000 })).toMatchObject({ reason: "expired" });
    expect(checkOAuthState(cipher, undefined, expected)).toMatchObject({ reason: "missing" });
    const other = createCipher({ current: Buffer.alloc(32, 4).toString("base64") });
    expect(checkOAuthState(cipher, sealOAuthState(other, state), expected)).toMatchObject({ reason: "tampered" });
  });

  it("seals and opens under the MeetPad label only", () => {
    const sealed = sealOAuthState(cipher, state);
    expect(() => cipher.decrypt(sealed, "meetpad:oauth-state")).not.toThrow();
    const before = cipher.encrypt(JSON.stringify(state), "opencalendar:oauth-state");
    expect(checkOAuthState(cipher, before, expected)).toMatchObject({ reason: "tampered" });
    const otherLabel = cipher.encrypt(JSON.stringify(state), "something-else");
    expect(checkOAuthState(cipher, otherLabel, expected)).toMatchObject({ reason: "tampered" });
  });

  it("reads the meetpad_oauth cookie only (the older oc_oauth name was dropped after 0.24)", () => {
    expect(oauthCookieFrom("a=1; meetpad_oauth=new%3D; b=2")).toBe("new%3D");
    expect(oauthCookieFrom("a=1; oc_oauth=old")).toBeUndefined();
    expect(oauthCookieFrom("oc_oauth=old; meetpad_oauth=new")).toBe("new");
    expect(oauthCookieFrom("xmeetpad_oauth=no")).toBeUndefined();
    expect(oauthCookieFrom(null)).toBeUndefined();
  });
});

describe("OAuth return state (the provider's `state` parameter)", () => {
  const keys = { current: Buffer.alloc(32, 3).toString("base64") };
  const cipher = createCipher(keys, () => undefined);
  const ret = { nonce: "n".repeat(32), origin: "https://acme.meet.test", provider: "google", exp: 10_000 };
  const body = (state: string) => state.slice(state.indexOf(".") + 1);

  it("carries the organization that sealed it and opens with that organization's key", () => {
    const state = sealReturnState(cipher, "acme", ret);
    expect(state.startsWith("acme.")).toBe(true);
    expect(openReturnState(cipher, state, 5_000)).toEqual({ organizationId: "acme", ...ret });
  });

  it("doesn't open under another organization's prefix, nor with another organization's key", () => {
    const acme = sealReturnState(cipher, "acme", ret);
    expect(openReturnState(cipher, `globex.${body(acme)}`, 5_000)).toBeNull();
    const globex = sealReturnState(cipher, "globex", ret);
    expect(openReturnState(cipher, `acme.${body(globex)}`, 5_000)).toBeNull();
    expect(() => cipher.forOrganization("globex").decrypt(body(acme), "meetpad:oauth-return")).toThrow();
  });

  it("refuses an expired, tampered, malformed or missing state", () => {
    const state = sealReturnState(cipher, "acme", ret);
    expect(openReturnState(cipher, state, 20_000)).toBeNull();
    expect(openReturnState(cipher, `${state.slice(0, -4)}AAAA`, 5_000)).toBeNull();
    expect(openReturnState(cipher, body(state), 5_000)).toBeNull();
    expect(openReturnState(cipher, `Acme.${body(state)}`, 5_000)).toBeNull();
    expect(openReturnState(cipher, `../x.${body(state)}`, 5_000)).toBeNull();
    expect(openReturnState(cipher, null, 5_000)).toBeNull();
    expect(openReturnState(cipher, "", 5_000)).toBeNull();
    // The cookie's label doesn't pass for a return state.
    expect(openReturnState(cipher, `acme.${cipher.forOrganization("acme").encrypt(JSON.stringify(ret), "meetpad:oauth-state")}`, 5_000)).toBeNull();
    const otherKey = createCipher({ current: Buffer.alloc(32, 4).toString("base64") }, () => undefined);
    expect(openReturnState(otherKey, state, 5_000)).toBeNull();
  });
});
