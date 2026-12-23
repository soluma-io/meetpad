import { calendarsToReconnect } from "@/features/calendars/server/reconnect";
import { requireUser } from "@/lib/auth/session";
import type { AvailabilityView } from "../views";
import { AvailabilityTabs } from "./availability-tabs";

/** The tab row of Availability's four pages (not of a schedule's page or the troubleshooter), with the count the sidebar row shows. */
export async function AvailabilityViews({ current }: { current: AvailabilityView }) {
  const user = await requireUser();
  return <AvailabilityTabs current={current} toReconnect={await calendarsToReconnect(user.id)} />;
}
