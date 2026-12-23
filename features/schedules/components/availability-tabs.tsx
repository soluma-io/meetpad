import { useTranslations } from "next-intl";
import { ViewRow, ViewTabs } from "@/components/shell/view-row";
import { AVAILABILITY_VIEWS, type AvailabilityView } from "../views";

/** Availability's tab row. `toReconnect`: the calendar connections that must be made again, counted on Calendars. */
export function AvailabilityTabs({ current, toReconnect }: { current: AvailabilityView; toReconnect: number }) {
  const t = useTranslations("availability.views");
  return (
    <ViewRow>
      <ViewTabs
        label={t("label")}
        tabs={AVAILABILITY_VIEWS.map((view) => ({
          label: t(view.label),
          href: view.href,
          current: view.id === current,
          ...(view.id === "calendars" && { count: toReconnect }),
        }))}
      />
    </ViewRow>
  );
}
