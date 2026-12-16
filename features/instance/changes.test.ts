import { describe, expect, it } from "vitest";
import { changedSettingKeys } from "./changes";

describe("changedSettingKeys (ADM-010)", () => {
  it("lists the keys whose value differs from the stored row, sorted", () => {
    const stored = { appName: "MeetPad", signupMode: "open", requireTwoFactor: false, loginMessage: null };
    expect(changedSettingKeys(stored, { signupMode: "invite_only", appName: "MeetPad", requireTwoFactor: true })).toEqual(["requireTwoFactor", "signupMode"]);
  });

  it("treats a missing row or column like null, and undefined patch values as untouched", () => {
    expect(changedSettingKeys(undefined, { appName: "Acme", loginMessage: null, description: undefined })).toEqual(["appName"]);
    expect(changedSettingKeys({ loginMessage: null }, { loginMessage: undefined })).toEqual([]);
  });

  it("compares objects by value, whatever the key order", () => {
    const stored = { theme: { light: { primary: "#000" }, dark: { primary: "#fff" } } };
    expect(changedSettingKeys(stored, { theme: { dark: { primary: "#fff" }, light: { primary: "#000" } } })).toEqual([]);
    expect(changedSettingKeys(stored, { theme: { dark: { primary: "#fff" }, light: { primary: "#111" } } })).toEqual(["theme"]);
  });
});
