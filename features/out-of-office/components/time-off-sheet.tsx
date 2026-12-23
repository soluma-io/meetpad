"use client";

import { CalendarOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { CONFIG_FIELD_CLASS, ConfigField } from "@/components/config-fields";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { DatePicker } from "@/components/ui/date-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { type ActionState, idle } from "@/lib/actions";
import { cn } from "@/lib/cn";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import { TIME_OFF_PATH } from "../days";
import { OOO_REASONS, type OooForm } from "../schemas";
import { createOooAction, updateOooAction } from "../server/actions";
import type { TimeOffEntry } from "./time-off-list";

const FORM_ID = "time-off-form";
const MAX_NOTE = 280;

type Initial = Omit<TimeOffEntry, "dates">;
const NEW: Initial = { id: "", startDate: "", endDate: "", reason: "unspecified", notes: null, forwardToUserId: null, forwardToName: null };

/** The sheet's fields with what they send. `errors` are the server's, by the names of what is sent. */
export function TimeOffFields({ initial, min, weekStart, errors }: {
  initial: Initial;
  /** The first day that can be picked. */
  min: string;
  weekStart: number;
  errors: Partial<Record<string, string>>;
}) {
  const t = useTranslations("availability.timeOff");
  const st = useServerText();
  const [values, setValues] = useState({ startDate: initial.startDate, endDate: initial.endDate, reason: initial.reason, notes: initial.notes ?? "" });
  const set = (patch: Partial<typeof values>) => setValues((v) => ({ ...v, ...patch }));
  const dateError = (key: "startDate" | "endDate") => (errors[key] ? (values[key] === "" ? t("pickDay") : st(errors[key])) : undefined);
  const day = (key: "startDate" | "endDate", id: string, label: string, onPick: (value: string) => void) => {
    const error = dateError(key);
    return (
      <ConfigField name={id} label={label} error={error}>
        <DatePicker
          id={id}
          name={key}
          value={values[key]}
          onValueChange={onPick}
          min={min}
          weekStartsOn={weekStart}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
      </ConfigField>
    );
  };
  return (
    <>
      <input type="hidden" name="id" value={initial.id} />
      <input type="hidden" name="reason" value={values.reason} />
      {/* Not offered here: an entry made through the API keeps the teammate it names. */}
      <input type="hidden" name="forwardToUserId" value={initial.forwardToUserId ?? ""} />
      <p className="text-sm text-muted-foreground">{t("sheetIntro")}</p>
      {/* One day is the common case: the first pick fills both. */}
      {day("startDate", "time-off-start", t("from"), (startDate) => set({ startDate, ...(values.endDate === "" && { endDate: startDate }) }))}
      {day("endDate", "time-off-end", t("to"), (endDate) => set({ endDate }))}
      <ConfigField name="time-off-reason" label={t("reason")} error={st(errors.reason)}>
        <Select value={values.reason} onValueChange={(reason) => set({ reason: reason as OooForm["reason"] })}>
          <SelectTrigger id="time-off-reason" className={cn(CONFIG_FIELD_CLASS, "data-[size=default]:h-8 max-medium:data-[size=default]:h-10")}>
            <SelectValue>{t(`reasons.${values.reason}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {OOO_REASONS.map((reason) => (
              <SelectItem key={reason} value={reason}>
                {t(`reasons.${reason}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ConfigField>
      <ConfigField name="time-off-notes" label={t("note")} hint={t("noteHint")} error={st(errors.notes)}>
        <Textarea
          id="time-off-notes"
          name="notes"
          rows={3}
          maxLength={MAX_NOTE}
          value={values.notes}
          onChange={(e) => set({ notes: e.target.value })}
          aria-invalid={errors.notes ? true : undefined}
          aria-describedby={errors.notes ? "time-off-notes-error" : "time-off-notes-hint"}
        />
      </ConfigField>
      {initial.forwardToName && <p className="text-[13px] text-muted-foreground">{t("forwardedTo", { name: initial.forwardToName })}</p>}
    </>
  );
}

/** "+ Time off" and an entry's Edit: whole days, the reason and a note. Save (Mod+Enter) closes the sheet. */
export function TimeOffSheet({ entry, min, weekStart }: { entry?: TimeOffEntry; min: string; weekStart: number }) {
  const t = useTranslations("availability.timeOff");
  const st = useServerText();
  const router = useRouter();
  const [state, action, pending] = useActionState<ActionState, FormData>(entry ? updateOooAction : createOooAction, idle);
  const errors = state.fieldErrors ?? {};
  const shown = ["startDate", "endDate", "reason", "notes"].some((key) => errors[key]);

  useEffect(() => {
    if (state.status === "success") router.replace(TIME_OFF_PATH, { scroll: false });
  }, [state, router]);

  return (
    <ShellSheet
      icon={CalendarOff}
      title={entry ? t("editTitle") : t("newTitle")}
      closeHref={TIME_OFF_PATH}
      footer={{ action: <SheetAction form={FORM_ID} disabled={pending}>{t("save")}</SheetAction> }}
    >
      <form id={FORM_ID} action={action} onSubmit={submitWithoutReset(action)} className="flex flex-col gap-4">
        <TimeOffFields initial={entry ?? NEW} min={min} weekStart={weekStart} errors={errors} />
        {state.status === "error" && !shown && (
          <Alert variant="destructive">
            <AlertDescription>{st(errors.forwardToUserId ?? state.message)}</AlertDescription>
          </Alert>
        )}
      </form>
    </ShellSheet>
  );
}
