import { getLocale } from "next-intl/server";
import { getDb } from "@/db/client";
import { getImpersonationConsent, listImpersonationHistory } from "../server/service";
import { ConsentSettings } from "./consent-settings";

/**
 * Server side of the member's impersonation settings (ADM-016): loads the consent and the history
 * from the audit log for `userId`. Place it in the member's Security settings.
 */
export async function ImpersonationSecurity({ userId, timeZone, hour12, locked }: { userId: string; timeZone: string; hour12: boolean; locked?: string }) {
  const db = getDb();
  const [consent, history, locale] = await Promise.all([getImpersonationConsent(db, userId), listImpersonationHistory(db, userId), getLocale()]);
  const format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone, hour12 });
  const items = history.map((item) => ({ ...item, at: format.format(item.at) }));
  return <ConsentSettings consent={consent} history={items} locked={locked} />;
}
