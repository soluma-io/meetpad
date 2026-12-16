import { describe, expect, it } from "vitest";
import { addressProven } from "./provision";

describe("addressProven (INT-020)", () => {
  const base = {
    emailVerified: true,
    disabled: false,
    providers: [] as string[],
    samlProvidersForDomain: [] as string[],
  };
  it("takes MeetPad's own links, a password, Google or the domain's SAML provider as proof", () => {
    expect(addressProven(base)).toBe(true);
    expect(addressProven({ ...base, providers: ["credential"] })).toBe(true);
    expect(addressProven({ ...base, providers: ["google"] })).toBe(true);
    expect(addressProven({ ...base, providers: ["saml-corp"], samlProvidersForDomain: ["saml-corp"] })).toBe(true);
    expect(addressProven({ ...base, providers: ["microsoft", "credential"] })).toBe(true);
  });
  it("refuses an unverified or disabled account, and a provider's word alone", () => {
    expect(addressProven({ ...base, emailVerified: false })).toBe(false);
    expect(addressProven({ ...base, disabled: true })).toBe(false);
    expect(addressProven({ ...base, providers: ["microsoft"] })).toBe(false);
    expect(addressProven({ ...base, providers: ["oidc"] })).toBe(false);
    expect(addressProven({ ...base, providers: ["saml-other"], samlProvidersForDomain: ["saml-corp"] })).toBe(false);
  });
});
