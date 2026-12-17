import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { getEnv } from "@/lib/env";

/** Six-digit codes emailed to prove an address (EVT-022, ADR-0024): stored only as a keyed hash, never logged. */

export const EMAIL_CODE_TTL_MS = 10 * 60_000;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;

export const newEmailCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, "0");

const digest = (scope: string, code: string): Buffer => createHmac("sha256", getEnv().AUTH_SECRET).update(`${scope}:${code}`).digest();

/** `scope` is what the code is for: a code for one thing never opens another. */
export const hashEmailCode = (scope: string, code: string): string => digest(scope, code).toString("hex");

export function emailCodeMatches(scope: string, code: string, storedHash: string): boolean {
  const expected = Buffer.from(storedHash, "hex");
  const given = digest(scope, code);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
