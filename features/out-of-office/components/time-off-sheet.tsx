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
const NEW: Initial = { id: "", startDate: "", endDate: "", reason: "unspecified", notes: null, forwardToUserId: null, forwardToName: null, createdByName: null };

type Dates = { startDate: string; endDate: string };

/** Someone the booking page may send people to while the subject is away. */
export type Teammate = { id: string; name: string };

/** "No one": a Select item's value can't be empty. */
const NO_ONE = "none";

/** Someone else whose days these are (a team member, from the team's Availability tab), in their own time zone. */
export type TimeOffSubject = { id: string; name: string; timeZone: string };

/** The sheet's fields with what they send. `errors` are the server's, by the names of what is sent; `sent`, the days they are about. */
export function TimeOffFields({ initial, subject, cover, min, weekStart, errors, sent }: {
  initial: Initial;
  subject?: TimeOffSubject;
  /** Who may be named to cover (`forwardCandidates`): the teammates the server accepts and the viewer may see. */
  cover: readonly Teammate[];
  /** The first day each picker offers (`firstPickable`). */
  min: { from: string; to: string };
  weekStart: number;
  errors: Partial<Record<string, string>>;
  sent?: Dates;
}) {
  const t = useTranslations("availability.timeOff");
  const st = useServerText();
  const [values, setValues] = useState({ startDate: initial.startDate, endDate: initial.endDate, reason: initial.reason, notes: initial.notes ?? "", forwardToUserId: initial.forwardToUserId ?? "" });
  const set = (patch: Partial<typeof values>) => setValues((v) => ({ ...v, ...patch }));
  // A refusal is about the day that was sent: another day has none until the next Save.
  const dateError = (key: keyof Dates) => (errors[key] && sent?.[key] === values[key] ? (values[key] === "" ? t("pickDay") : st(errors[key])) : undefined);
  const day = (key: keyof Dates,id: string, label: string, onPick: (value: string) => void) => {
    const error = dateError(key);
    return (
      <ConfigField name={id} label={label} error={error}>
        <DatePicker
          id={id}
          name={key}
          value={values[key]}
          onValueChange={onPick}
          min={key === "startDate" ? min.from : min.to}
          weekStartsOn={weekStart}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
      </ConfigField>
    );
  };
  // The teammate the entry names stays a choice, by name, when the sheet no longer offers them (they left the
  // team or were disabled): the server's refusal then sits under the field until another is picked.
  const named = initial.forwardToUserId && !cover.some((c) => c.id === initial.forwardToUserId) ? [{ id: initial.forwardToUserId, name: initial.forwardToName ?? "" }] : [];
  const choices = [...named, ...cover];
  const coverError = st(errors.forwardToUserId);
  const coverLocked = choices.length === 0 ? (subject ? t("coverLockedFor", { name: subject.name }) : t("coverLocked")) : null;
  const chosen = choices.find((c) => c.id === values.forwardToUserId);
  return (
    <>
      <input type="hidden" name="id" value={initial.id} />
      {subject && <input type="hidden" name="subjectId" value={subject.id} />}
      <input type="hidden" name="reason" value={values.reason} />
      <input type="hidden" name="forwardToUserId" value={values.forwardToUserId} />
      <p className="text-sm text-muted-foreground">
        {/* Not the member's time zone by name: the API shows a manager the days, not the zone. */}
        {subject ? t("sheetIntroFor") : t("sheetIntro")}
      </p>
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
      <ConfigField name="time-off-notes" label={t("note")} hint={subject ? t("noteHintFor", { name: subject.name }) : t("noteHint")} error={st(errors.notes)}>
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
      <ConfigField name="time-off-cover" label={t("cover")} hint={subject ? t("coverHintFor", { name: subject.name }) : t("coverHint")} error={coverError} locked={coverLocked}>
        <Select value={values.forwardToUserId || NO_ONE} onValueChange={(id) => set({ forwardToUserId: id === NO_ONE ? "" : id })} disabled={coverLocked !== null}>
          <SelectTrigger
            id="time-off-cover"
            className={cn(CONFIG_FIELD_CLASS, "data-[size=default]:h-8 max-medium:data-[size=default]:h-10")}
            aria-invalid={coverError ? true : undefined}
            {...(coverLocked ? { "data-locked": "", "aria-describedby": "time-off-cover-locked" } : { "aria-describedby": coverError ? "time-off-cover-error" : "time-off-cover-hint" })}
          >
            <SelectValue>{chosen?.name ?? t("coverNone")}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_ONE}>{t("coverNone")}</SelectItem>
            {choices.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ConfigField>
    </>
  );
}

/**
 * Sends the sheet. A request that never got an answer (the browser's fetch failed: no connection) is
 * said in the words the save footers use, as an answer the sheet shows like any refusal. Anything else,
 * a redirect from the server (signed out, viewing only) included, goes on to the error boundary.
 */
export async function saveEntry(
  save: typeof createOooAction,
  prev: ActionState,
  data: FormData,
  offline: string,
): Promise<ActionState> {
  try {
    return await save(prev, data);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return { status: "error", message: offline };
  }
}

/**
 * "+ Time off" and an entry's Edit: whole days, the reason and a note. Save (Mod+Enter) closes the sheet. On a
 * team's Availability tab it is a member's (`subject`), and goes back to `closeHref` there.
 */
export function TimeOffSheet({ entry, subject, cover, min, weekStart, closeHref = TIME_OFF_PATH }: {
  entry?: TimeOffEntry;
  subject?: TimeOffSubject;
  cover: readonly Teammate[];
  min: { from: string; to: string };
  weekStart: number;
  closeHref?: string;
}) {
  const t = useTranslations("availability.timeOff");
  const st = useServerText();
  const offline = useTranslations("ui.saveFooter")("offline");
  const router = useRouter();
  const save = entry ? updateOooAction : createOooAction;
  const [{ state, sent }, action, pending] = useActionState<{ state: ActionState; sent?: Dates }, FormData>(
    async (prev, data) => ({ state: await saveEntry(save, prev.state, data, offline), sent: { startDate: String(data.get("startDate")), endDate: String(data.get("endDate")) } }),
    { state: idle },
  );
  const errors = state.fieldErrors ?? {};
  const shown = ["startDate", "endDate", "reason", "notes", "forwardToUserId"].some((key) => errors[key]);

  useEffect(() => {
    if (state.status === "success") router.replace(closeHref, { scroll: false });
  }, [state, router, closeHref]);

  return (
    <ShellSheet
      icon={CalendarOff}
      title={subject ? t(entry ? "editTitleFor" : "newTitleFor", { name: subject.name }) : t(entry ? "editTitle" : "newTitle")}
      closeHref={closeHref}
      footer={{ action: <SheetAction form={FORM_ID} disabled={pending}>{t("save")}</SheetAction> }}
    >
      <form id={FORM_ID} action={action} onSubmit={submitWithoutReset(action)} className="flex flex-col gap-4">
        <TimeOffFields initial={entry ?? NEW} subject={subject} cover={cover} min={min} weekStart={weekStart} errors={errors} sent={sent} />
        {state.status === "error" && !shown && (
          <Alert variant="destructive">
            <AlertDescription>{st(state.message)}</AlertDescription>
          </Alert>
        )}
      </form>
    </ShellSheet>
  );
}
