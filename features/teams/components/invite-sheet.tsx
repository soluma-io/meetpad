"use client";

import { MailPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";
import { CONFIG_FIELD_CLASS, ConfigField } from "@/components/config-fields";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { type ActionState, idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import { SeatBillNote } from "@/features/billing/components/seat-bill-note";
import type { SeatBill } from "@/features/billing/server/seat-note";
import { type CsvAction, CsvInviteForm } from "./csv-invite";
import { LinkInviteForm } from "./invite-links";

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** The three ways in: an email invitation, a link to share, a CSV file of addresses. */
export const INVITE_WAYS = ["email", "link", "csv"] as const;
export type InviteWay = (typeof INVITE_WAYS)[number];

const FORM_IDS: Record<InviteWay, string> = { email: "invite-email-form", link: "invite-link-form", csv: "invite-csv-form" };
const SUBMIT_KEYS = { email: "send", link: "createLink", csv: "sendAll" } as const satisfies Record<InviteWay, string>;
const LABEL_KEYS = { email: "email", link: "link", csv: "csv" } as const satisfies Record<InviteWay, string>;

/**
 * The Invite sheet (an admin's, rules 2, 3, 10 and 11): one sheet, three ways in, picked with a
 * segmented control under the head (Email, Link, CSV file). Each way is its own form; the footer's
 * action carries out the one showing ("Send invite", "Create link", "Send invitations", Mod+Enter).
 * The way is part of the address (`how=`), so reload and back keep it. Everyone who comes in
 * joins as a team member.
 */
export function InviteSheet({
  how: initial,
  wayHref,
  closeHref,
  actions,
  bill = null,
}: {
  how: InviteWay;
  /** The sheet's address without its way; the way's name follows it. */
  wayHref: string;
  closeHref: string;
  actions: { email: Action; link: Action; csv: CsvAction };
  /** What one more account does to the bill (`addedSeatBill`): someone without an account takes a seat. */
  bill?: SeatBill | null;
}) {
  const t = useTranslations("teamMembers.invite");
  const router = useRouter();
  const [how, setHow] = useState<InviteWay>(initial);
  const pick = (next: InviteWay) => {
    setHow(next);
    router.replace(`${wayHref}${next}`, { scroll: false });
  };
  return (
    <ShellSheet
      icon={MailPlus}
      title={t("title")}
      closeHref={closeHref}
      footer={{ action: <SheetAction form={FORM_IDS[how]}>{t(SUBMIT_KEYS[how])}</SheetAction> }}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <span id="invite-how" className="text-xs text-muted-foreground">
            {t("how")}
          </span>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={0}
            value={how}
            onValueChange={(next) => next && pick(next as InviteWay)}
            aria-labelledby="invite-how"
            className="w-full"
          >
            {INVITE_WAYS.map((way) => (
              <ToggleGroupItem key={way} value={way} className="flex-1">
                {t(LABEL_KEYS[way])}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        {how === "email" && <EmailInviteForm formId={FORM_IDS.email} send={actions.email} />}
        {how === "link" && <LinkInviteForm formId={FORM_IDS.link} create={actions.link} />}
        {how === "csv" && <CsvInviteForm formId={FORM_IDS.csv} upload={actions.csv} />}
        <p className="text-xs text-muted-foreground">{t("asMember")}</p>
        <SeatBillNote bill={bill} way="invite" />
      </div>
    </ShellSheet>
  );
}

/** The Email way: one address; the field empties once the invitation is sent, ready for the next. */
function EmailInviteForm({ formId, send }: { formId: string; send: Action }) {
  const t = useTranslations("teamMembers.invite");
  const st = useServerText();
  const [email, setEmail] = useState("");
  const [state, action] = useActionState<ActionState, FormData>(async (prev, formData) => {
    const result = await send(prev, formData);
    if (result.status === "success") setEmail("");
    return result;
  }, idle);
  const fieldError = state.fieldErrors?.email;
  return (
    <form id={formId} action={action} onSubmit={submitWithoutReset(action)} className="flex flex-col gap-4">
      <input type="hidden" name="payload" value={JSON.stringify({ email })} />
      <p className="text-sm text-muted-foreground">{t("emailIntro")}</p>
      <ConfigField name="invite-email" label={t("emailField")} error={fieldError ? st(fieldError) : undefined}>
        <Input
          id="invite-email"
          type="email"
          autoComplete="off"
          required
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={CONFIG_FIELD_CLASS}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? "invite-email-error" : undefined}
        />
      </ConfigField>
      {state.message && !fieldError && (
        <Alert variant={state.status === "error" ? "destructive" : "success"}>
          <AlertDescription>{st(state.message)}</AlertDescription>
        </Alert>
      )}
    </form>
  );
}
