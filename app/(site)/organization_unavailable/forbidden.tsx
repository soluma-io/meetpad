import { getTranslations } from "next-intl/server";
import { Notice } from "@/components/notice";

/**
 * The notice of an organization the platform suspended or cancelled: what `forbidden()` in this
 * segment's page renders, with status 403 (see the page).
 */
export default async function OrganizationUnavailable() {
  const t = await getTranslations("booking.unavailable");
  return <Notice heading={t("heading")} lines={[t("body")]} />;
}
