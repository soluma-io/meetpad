import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Notice } from "@/components/notice";
import { UNAVAILABLE_HEADER } from "@/lib/tenant/mode";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("booking.unavailable");
  return { title: t("title"), robots: { index: false } };
}

/**
 * Shown in place of every page of an organization the platform suspended or cancelled (ADR-0023,
 * Stage 5): its booking pages, its sign-in and its dashboard alike. `proxy.ts` rewrites to it, marks
 * the request and sets the status, 403, as the organization's API answers: the platform refuses the
 * organization, the server itself is fine. 503 would tell monitors the server is down and crawlers to
 * come back, and a suspension has no time to give in Retry-After (a cancellation never ends).
 *
 * The page renders the notice itself rather than throwing `forbidden()`: a thrown interrupt makes
 * Next.js send an empty document that its script fills in, so the notice would not be in the first
 * answer. Reached any other way, the page does not exist.
 */
export default async function OrganizationUnavailablePage() {
  if ((await headers()).get(UNAVAILABLE_HEADER) !== "1") notFound();
  const t = await getTranslations("booking.unavailable");
  return <Notice heading={t("heading")} lines={[t("body")]} />;
}
