import { describe, expect, it } from "vitest";
import { backupCodesText, manualKey, needsTwoFactorSetup, twoFactorSetupHref } from "./two-factor-policy";

describe("needsTwoFactorSetup", () => {
  it("is true only when the instance requires two-factor and the member has none", () => {
    expect(needsTwoFactorSetup({ required: true, enabled: false, oidcOnly: false })).toBe(true);
    expect(needsTwoFactorSetup({ required: true, enabled: true, oidcOnly: false })).toBe(false);
    expect(needsTwoFactorSetup({ required: false, enabled: false, oidcOnly: false })).toBe(false);
  });

  it("is false when people only sign in through the identity provider, which owns their second factor", () => {
    expect(needsTwoFactorSetup({ required: true, enabled: false, oidcOnly: true })).toBe(false);
  });
});

describe("manualKey", () => {
  const uri = "otpauth://totp/MeetPad:ada%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=MeetPad&digits=6&period=30";

  it("reads the secret from the authenticator URI, in groups of four", () => {
    expect(manualKey(uri)).toBe("JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP");
  });

  it("is empty for a URI without a secret", () => {
    expect(manualKey("otpauth://totp/MeetPad:ada?issuer=MeetPad")).toBe("");
    expect(manualKey("not a uri")).toBe("");
  });
});

describe("backupCodesText", () => {
  it("puts one code per line under a heading, for copying or saving as a file", () => {
    expect(backupCodesText("MeetPad backup codes for ada@example.com", ["aaaaa-bbbbb", "ccccc-ddddd"])).toBe(
      "MeetPad backup codes for ada@example.com\n\naaaaa-bbbbb\nccccc-ddddd\n",
    );
  });
});

describe("twoFactorSetupHref", () => {
  it("keeps the page the member was opening, to go on to after setup", () => {
    expect(twoFactorSetupHref("/bookings?status=upcoming")).toBe("/two-factor/setup?next=%2Fbookings%3Fstatus%3Dupcoming");
  });

  it("drops a missing, unsafe or two-factor path", () => {
    expect(twoFactorSetupHref(null)).toBe("/two-factor/setup");
    expect(twoFactorSetupHref("//evil.example")).toBe("/two-factor/setup");
    expect(twoFactorSetupHref("/two-factor/setup?next=%2Fx")).toBe("/two-factor/setup");
    expect(twoFactorSetupHref("/home")).toBe("/two-factor/setup");
  });
});
