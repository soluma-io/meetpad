import { useTranslations } from "next-intl";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/features/dashboard/components/copy-button";
import { NeedsRow, ROW_ACTION_CLASS } from "@/features/dashboard/components/needs-row";
import { ORGANIZATION_STEPS, type OrganizationStep } from "../onboarding";
import { markSetupDoneAction } from "../server/onboarding-actions";

const LINKS = {
  hours: "/availability",
  invite: "/settings/users?sheet=invite",
  sso: "/settings/access",
  domain: "/settings/general?domains=add",
} as const;

export const openOrganizationSteps = (done: Record<OrganizationStep, boolean>): OrganizationStep[] => ORGANIZATION_STEPS.filter((step) => !done[step]);

/**
 * "Needs you" rows for setting a self-serve organization up (ADR-0024), on its administrators' Home.
 * A step goes once it is done, or when "Done" says so: nobody has to want a domain of their own.
 */
export function OrganizationSteps({ steps, bookingPage }: { steps: readonly OrganizationStep[]; bookingPage: string | null }) {
  const t = useTranslations("shell.home.organization");
  return steps.map((step) => (
      <NeedsRow
        key={step}
        id={`setup-${step}`}
        title={t(`${step}.title`)}
        subline={t(`${step}.hint`)}
        action={
          <>
            {step === "share" ? (
              <CopyButton value={bookingPage ?? ""} variant="outline" className={ROW_ACTION_CLASS}>
                {t("share.action")}
              </CopyButton>
            ) : (
              <Button asChild variant="outline" className={ROW_ACTION_CLASS}>
                <Link href={LINKS[step]}>{t(`${step}.action`)}</Link>
              </Button>
            )}
            <form action={markSetupDoneAction.bind(null, step)}>
              <Button type="submit" variant="ghost" className={ROW_ACTION_CLASS} aria-label={t("doneLabel", { step: t(`${step}.title`) })}>
                {t("done")}
              </Button>
            </form>
          </>
        }
      />
    ));
}
