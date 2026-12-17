import type { SelfServe } from "@/lib/env-hosted";
import { SIGNUP_TTL_MS } from "./service";

/**
 * The sign-up host's two cookies (ADR-0024). Over https they carry the `__Host-` prefix: an
 * organization's host is a name below this one, and without it that host could set them for this one.
 */
const name = (config: SelfServe, base: string): string => (config.url.startsWith("https://") ? `__Host-${base}` : base);

export const signupCookie = (config: SelfServe): string => name(config, "meetpad_signup");
export const oauthCookie = (config: SelfServe): string => name(config, "meetpad_signup_oauth");

const options = (config: SelfServe, maxAgeMs: number) =>
  ({ httpOnly: true, sameSite: "lax", secure: config.url.startsWith("https://"), path: "/", maxAge: Math.floor(maxAgeMs / 1000) }) as const;

export const signupCookieOptions = (config: SelfServe) => options(config, SIGNUP_TTL_MS);
export const oauthCookieOptions = (config: SelfServe) => options(config, 10 * 60_000);
export const expired = (config: SelfServe) => options(config, 0);
