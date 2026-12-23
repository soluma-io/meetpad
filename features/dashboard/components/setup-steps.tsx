import { useTranslations } from "next-intl";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CALENDARS_PATH } from "@/features/calendars/components/display";
import { NeedsRow, ROW_ACTION_CLASS } from "./needs-row";
import { TimeZoneStep } from "./time-zone-step";

export type SetupStep = { id: "email" | "username" | "timeZone" | "eventType" | "calendar"; done: boolean; description?: string };

const ACTIONS = {
  username: { href: "/settings", message: "setup.action.username" },
  eventType: { href: "/event-types/new", message: "setup.action.eventType" },
  calendar: { href: CALENDARS_PATH, message: "setup.action.calendar" },
} as const;

/** The set-up steps still open, in order; a step once done no longer shows. */
export const openSteps = (steps: readonly SetupStep[]): SetupStep[] => steps.filter((s) => !s.done);

/** "Needs you" rows for the set-up steps not done yet: the step, a quiet hint, and where it is done. */
export function SetupSteps({ steps }: { steps: readonly SetupStep[] }) {
  const t = useTranslations("shell.home");
  return openSteps(steps).map((step) => {
    if (step.id === "timeZone") return <TimeZoneStep key={step.id} />;
    const action = step.id === "email" ? undefined : ACTIONS[step.id];
    return (
      <NeedsRow
        key={step.id}
        id={`setup-${step.id}`}
        title={t(`setup.step.${step.id}`)}
        subline={step.description}
        action={
          action && (
            <Button asChild variant="outline" className={ROW_ACTION_CLASS}>
              <Link href={action.href}>{t(action.message)}</Link>
            </Button>
          )
        }
      />
    );
  });
}
