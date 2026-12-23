import { getTranslations } from "next-intl/server";
import { impersonationStatus } from "@/lib/auth/impersonation-policy";
import { getSession } from "@/lib/auth/session";
import { requestTime } from "@/lib/clock";

/**
 * Why the member's own settings are off while an admin is signed in as them (ADM-016); empty for
 * everyone else. `account`: how they sign in, their consent and deleting the account, never changed
 * from here. `viewOnly`: every setting, when the member allowed looking only. The actions refuse the
 * same changes (`requireUser`); this only says so before anyone tries.
 */
export async function impersonationLocks(): Promise<{ account?: string; viewOnly?: string }> {
  const session = await getSession();
  if (!session) return {};
  const status = impersonationStatus(session, requestTime());
  if (status.kind !== "active") return {};
  const t = await getTranslations("impersonation.locked");
  const { name } = session.user;
  return { account: t("account", { name }), ...(!status.write && { viewOnly: t("viewOnly", { name }) }) };
}
