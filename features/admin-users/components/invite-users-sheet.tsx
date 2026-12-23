"use client";

import { MailPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";
import { ConfigField } from "@/components/config-fields";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { type ActionState, idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import { SeatBillNote } from "@/features/billing/components/seat-bill-note";
import type { SeatBill } from "@/features/billing/server/seat-note";
import { MAX_INVITE_EMAILS } from "../schemas";
import { inviteUsersAction } from "../server/invite-actions";

const FORM_ID = "invite-users-form";
const ROLES = ["user", "admin"] as const;

/**
 * Settings > Users > Invite (rules 2, 3, 10, 11): the sheet "+ Invite" opens. Addresses, one per
 * line or separated by commas, and the role they all get (Member unless picked); "Send invite" in
 * the footer (Mod+Enter). Sent, the sheet closes and the invitations show under the accounts.
 */
export function InviteUsersSheet({ closeHref, bill = null }: { closeHref: string; /** What one more account does to the bill (`addedSeatBill`). */ bill?: SeatBill | null }) {
  const t = useTranslations("admin.users.invite");
  const st = useServerText();
  const [state, action] = useActionState<ActionState, FormData>(inviteUsersAction, idle);
  const [values, setValues] = useState<{ emails: string; role: (typeof ROLES)[number] }>({ emails: "", role: "user" });
  const errors = state.fieldErrors ?? {};
  const emailsError = errors.emails ? st(errors.emails) : undefined;

  return (
    <ShellSheet icon={MailPlus} title={t("title")} closeHref={closeHref} footer={{ action: <SheetAction form={FORM_ID}>{t("send")}</SheetAction> }}>
      <form id={FORM_ID} action={action} onSubmit={submitWithoutReset(action)} className="flex flex-col gap-4">
        <input type="hidden" name="payload" value={JSON.stringify(values)} />
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
        <ConfigField name="invite-users-emails" label={t("emails")} hint={t("emailsHint", { max: MAX_INVITE_EMAILS })} error={emailsError}>
          <Textarea
            id="invite-users-emails"
            value={values.emails}
            required
            autoFocus
            rows={4}
            maxLength={10_000}
            autoComplete="off"
            spellCheck={false}
            placeholder={t("emailsPlaceholder")}
            aria-invalid={emailsError ? true : undefined}
            aria-describedby={emailsError ? "invite-users-emails-error" : "invite-users-emails-hint"}
            onChange={(e) => {
              const emails = e.target.value;
              setValues((v) => ({ ...v, emails }));
            }}
          />
        </ConfigField>
        <div className="flex flex-col gap-1.5">
          <span id="invite-users-role" className="text-xs text-muted-foreground">
            {t("role")}
          </span>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={0}
            value={values.role}
            onValueChange={(role) => role && setValues((v) => ({ ...v, role: role as (typeof ROLES)[number] }))}
            aria-labelledby="invite-users-role"
            className="w-full"
          >
            {ROLES.map((role) => (
              <ToggleGroupItem key={role} value={role} className="flex-1" data-testid={`invite-role-${role}`}>
                {t(`roles.${role}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <span className="text-xs text-muted-foreground">{values.role === "admin" ? t("roleAdminHint") : t("roleMemberHint")}</span>
        </div>
        <SeatBillNote bill={bill} way="invite" />
        {state.status === "error" && state.message && !emailsError && (
          <Alert variant="destructive">
            <AlertDescription>{st(state.message)}</AlertDescription>
          </Alert>
        )}
      </form>
    </ShellSheet>
  );
}
