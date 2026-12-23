import { getDb } from "@/db/client";
import { countInvalidCredentials } from "@/features/calendars/server/connections";
import { requireUser } from "@/lib/auth/session";
import type { AvailabilityView } from "../views";
import { AvailabilityTabs } from "./availability-tabs";

/** The tab row of Availability's four pages (not of a schedule's page or the troubleshooter), with the count the sidebar row shows. */
export async function AvailabilityViews({ current }: { current: AvailabilityView }) {
  const user = await requireUser();
  return <AvailabilityTabs current={current} toReconnect={await countInvalidCredentials(getDb(), user.id)} />;
}
