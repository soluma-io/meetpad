import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signAction, verifyAction } from "./signed-links";

const SECRET = "s".repeat(32);
const input = { subject: "booking-1", action: "accept", expiresAt: 2_000 };

describe("signed action links", () => {
  it("verifies its own signatures until they expire", () => {
    const sig = signAction(SECRET, input);
    expect(verifyAction(SECRET, input, sig, 1_000)).toBe(true);
    expect(verifyAction(SECRET, input, sig, 2_001)).toBe(false);
  });

  it("binds subject, action, expiry and secret", () => {
    const sig = signAction(SECRET, input);
    expect(verifyAction(SECRET, { ...input, action: "reject" }, sig, 1_000)).toBe(false);
    expect(verifyAction(SECRET, { ...input, subject: "booking-2" }, sig, 1_000)).toBe(false);
    expect(verifyAction(SECRET, { ...input, expiresAt: 3_000 }, sig, 1_000)).toBe(false);
    expect(verifyAction("t".repeat(32), input, sig, 1_000)).toBe(false);
    expect(verifyAction(SECRET, input, null, 1_000)).toBe(false);
    expect(verifyAction(SECRET, input, "x", 1_000)).toBe(false);
  });

  /** A signature as a link sent before the rename carries it: key derived with the "opencalendar:" label. */
  const legacySignature = (secret: string, i: typeof input) => {
    const key = createHmac("sha256", secret).update("opencalendar:signed-link:v1").digest();
    return createHmac("sha256", key).update(`${i.subject}|${i.action}|${i.expiresAt}`).digest("base64url");
  };

  it("signs with the MeetPad label and still verifies links signed before the rename", () => {
    const old = legacySignature(SECRET, input);
    expect(signAction(SECRET, input)).not.toBe(old);
    expect(verifyAction(SECRET, input, old, 1_000)).toBe(true);
    expect(verifyAction(SECRET, input, old, 2_001)).toBe(false);
    expect(verifyAction(SECRET, { ...input, action: "reject" }, old, 1_000)).toBe(false);
    expect(verifyAction("t".repeat(32), input, old, 1_000)).toBe(false);
  });
});
