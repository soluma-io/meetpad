"use server";

import { getTranslations } from "next-intl/server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getOwnerDb } from "@/db/client";
import { WELCOME_PATH } from "@/features/hosted/onboarding";
import { platformDeps } from "@/features/platform/server/runtime";
import { signInLinkFor } from "@/lib/auth/server";
import type { SelfServe } from "@/lib/env-hosted";
import { requestLocale } from "@/lib/i18n/request";
import { errorSummary, logger } from "@/lib/logger";
import { clientIp, overLocalLimit, overServerLimit } from "@/lib/security/public-limits";
import { frontDoorOf } from "@/lib/tenant/front-door";
import { FRONT_DOOR_PATH } from "@/lib/tenant/front-door-path";
import { organizationSignInUrl } from "@/lib/tenant/origin";
import { slugProblem, suggestSlug } from "../slug";
import type { FormState, SlugState } from "../state";
import { chosenTerms, knownTimeZone } from "../terms";
import { beginSignup, codeEmail, currentSignup } from "./begin";
import { expired, signupCookie } from "./cookies";
import { sendSignupEmail } from "./mail";
import { createOrganization, dropSignup, organizationAt, renewSignupCode, signInPlaces, SignupError, slugAvailable, verifySignupCode } from "./service";

/**
 * The sign-up host's forms (ADR-0024). Actions can be posted to any page, so each one first asks
 * whether the request came in at the front door, and then for this browser's own sign-up.
 */

const ORGANIZATION_STEP = `${FRONT_DOOR_PATH}/organization`;
/** Where a new organization's administrator lands, signed in. */
const FIRST_PAGE = WELCOME_PATH;

async function enter(): Promise<{ config: SelfServe; client: string } | null> {
  const requestHeaders = await headers();
  const config = frontDoorOf(requestHeaders);
  return config && { config, client: clientIp(requestHeaders) };
}

const email = z.string().trim().toLowerCase().email().max(254);
const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
};

export async function startAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("signup.errors");
  const front = await enter();
  if (!front) return { error: t("failed") };
  const values = { email: text(form, "email").slice(0, 254) };
  const address = email.safeParse(values.email);
  if (!address.success) return { fieldErrors: { email: t("email") }, values };
  if ((await overServerLimit("signupClient", front.client)) || (await overServerLimit("signupEmail", address.data))) return { error: t("limit"), values };
  await beginSignup(getOwnerDb(), front.config, {
    email: address.data,
    ...chosenTerms({ plan: text(form, "plan"), billing: text(form, "billing") }),
    locale: await requestLocale(),
    timeZone: knownTimeZone(text(form, "tz")),
  });
  redirect(FRONT_DOOR_PATH);
}

export async function resendAction(): Promise<FormState> {
  const t = await getTranslations("signup");
  const front = await enter();
  if (!front) return { error: t("errors.failed") };
  const db = getOwnerDb();
  const row = await currentSignup(db, front.config);
  if (!row) redirect(FRONT_DOOR_PATH);
  if ((await overServerLimit("signupClient", front.client)) || (await overServerLimit("signupEmail", row.email))) return { error: t("errors.limit") };
  const renewed = await renewSignupCode(db, row.id);
  if (!renewed) redirect(ORGANIZATION_STEP);
  await codeEmail(front.config, renewed.email, renewed.code, row.locale);
  return { notice: t("code.resent") };
}

export async function codeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("signup.errors");
  const front = await enter();
  if (!front) return { error: t("failed") };
  const db = getOwnerDb();
  const row = await currentSignup(db, front.config);
  if (!row) redirect(FRONT_DOOR_PATH);
  if (await overServerLimit("signupCode", front.client)) return { error: t("limit") };
  const code = text(form, "code").replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return { fieldErrors: { code: t("codeShape") } };
  const result = await verifySignupCode(db, row.id, code);
  if (result !== "verified") return { fieldErrors: { code: result === "wrong" ? t("codeWrong") : t("codeExpired") } };
  redirect(ORGANIZATION_STEP);
}

/** "Use another address": this browser starts over. */
export async function restartAction(): Promise<void> {
  const front = await enter();
  if (!front) return;
  const db = getOwnerDb();
  const row = await currentSignup(db, front.config);
  if (row) await dropSignup(db, row.id);
  (await cookies()).set(signupCookie(front.config), "", expired(front.config));
  redirect(FRONT_DOOR_PATH);
}

/** The address while it is typed. Only for someone who proved their own, so nobody can list organizations from outside. */
export async function checkSlugAction(slug: string): Promise<SlugState> {
  const front = await enter();
  if (!front || typeof slug !== "string") return "unknown";
  const problem = slugProblem(slug);
  if (problem) return problem;
  if (overLocalLimit("signupSlug", front.client)) return "unknown";
  const db = getOwnerDb();
  const row = await currentSignup(db, front.config);
  if (!row?.verifiedAt) return "unknown";
  return (await slugAvailable(db, slug, front.config.baseDomain)) ? "free" : "taken";
}

/** Into the organization, signed in: the browser's own proof of the address stands in for the emailed link. */
async function openOrganization(organizationId: string, address: string): Promise<string | null> {
  try {
    return await signInLinkFor(organizationId, address, FIRST_PAGE);
  } catch (error) {
    logger.error("signup.sign_in_link_failed", { organizationId, ...errorSummary(error) });
    return null;
  }
}

export async function createAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("signup.errors");
  const front = await enter();
  if (!front) return { error: t("failed") };
  const { config } = front;
  const db = getOwnerDb();
  const row = await currentSignup(db, config);
  if (!row?.verifiedAt) redirect(FRONT_DOOR_PATH);
  const values = { name: text(form, "name"), organization: text(form, "organization"), slug: "" };
  // Left empty (or sent before the page could suggest one): made from the name.
  values.slug = text(form, "slug").toLowerCase() || suggestSlug(values.organization);
  let organizationId = row.organizationId;
  if (!organizationId) {
    const fieldErrors: NonNullable<FormState["fieldErrors"]> = {};
    if (!values.name || values.name.length > 100) fieldErrors.name = t("name");
    if (!values.organization || values.organization.length > 100) fieldErrors.organization = t("organization");
    const problem = slugProblem(values.slug);
    if (problem) fieldErrors.slug = t(`slug.${problem}`);
    if (Object.keys(fieldErrors).length) return { fieldErrors, values };
    if (await overServerLimit("signupCreate", front.client)) return { error: t("limit"), values };
    try {
      const input = { personName: values.name, organizationName: values.organization, slug: values.slug };
      ({ organizationId } = await createOrganization(db, row.id, input, { platform: platformDeps(), selfServe: config }));
    } catch (error) {
      if (!(error instanceof SignupError)) {
        logger.error("signup.create_failed", errorSummary(error));
        return { error: t("failed"), values };
      }
      if (error.code === "unproven") redirect(FRONT_DOOR_PATH);
      if (error.code === "too_many") return { error: t("tooMany"), values };
      return { fieldErrors: { slug: t(`slug.${error.code}`) }, values };
    }
  }
  const link = await openOrganization(organizationId, row.email);
  // The organization exists: the page now offers to open it, and the welcome email has its address.
  if (!link) return { error: t("open"), values };
  redirect(link);
}

/** "Where do I sign in?": the same answer whether or not the address is known. */
export async function findAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("signup");
  const front = await enter();
  if (!front) return { error: t("errors.failed") };
  const { config } = front;
  const values = { email: text(form, "email").slice(0, 254) };
  const address = email.safeParse(values.email);
  if (!address.success) return { fieldErrors: { email: t("errors.email") }, values };
  if ((await overServerLimit("signupClient", front.client)) || (await overServerLimit("signupEmail", address.data))) return { error: t("errors.limit"), values };
  const places = await signInPlaces(getOwnerDb(), address.data);
  const organizations = await Promise.all(places.map(async ({ organizationId, name }) => ({ name: name.slice(0, 200), url: `${await organizationSignInUrl(organizationId)}/login` })));
  await sendSignupEmail({ to: address.data, template: "sign-in-places", props: { organizations, signupUrl: config.url, locale: await requestLocale() } });
  return { notice: t("login.sent", { email: address.data }), values };
}

/** Straight to an organization whose address is known. */
export async function goAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("signup.errors");
  const front = await enter();
  if (!front) return { error: t("failed") };
  const values = { address: text(form, "address").slice(0, 253) };
  if (!values.address) return { fieldErrors: { address: t("address") }, values };
  if (overLocalLimit("signupSlug", front.client)) return { error: t("limit"), values };
  const organizationId = await organizationAt(getOwnerDb(), values.address, front.config.baseDomain);
  if (!organizationId) return { fieldErrors: { address: t("address") }, values };
  redirect(`${await organizationSignInUrl(organizationId)}/login`);
}
