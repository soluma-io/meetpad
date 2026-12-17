import { cookies } from "next/headers";
import type { Database } from "@/db/client";
import type { SelfServe } from "@/lib/env-hosted";
import { signupCookie, signupCookieOptions } from "./cookies";
import { sendSignupEmail } from "./mail";
import { findSignup, type StartInput, startSignup } from "./service";

export const codeEmail = (config: SelfServe, to: string, code: string, locale: string) =>
  sendSignupEmail({ to, template: "signup-code", props: { code, url: config.url, locale } });

/** Starts a sign-up in this browser and sends its code, unless a provider vouched for the address. */
export async function beginSignup(db: Database, config: SelfServe, input: StartInput): Promise<{ proven: boolean }> {
  const { token, row, code } = await startSignup(db, input);
  if (code) await codeEmail(config, row.email, code, row.locale);
  (await cookies()).set(signupCookie(config), token, signupCookieOptions(config));
  return { proven: code === null };
}

/** This browser's sign-up, if it has one. */
export async function currentSignup(db: Database, config: SelfServe) {
  return findSignup(db, (await cookies()).get(signupCookie(config))?.value);
}
