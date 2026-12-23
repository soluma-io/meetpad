"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { ConfigField } from "@/components/config-fields";
import { ConfigSection, type Crumb } from "@/components/config-page";
import { PageHeader } from "@/components/page-header";
import { TopBarMenu } from "@/components/overflow-menu";
import { PageFrame } from "@/components/shell/page-frame";
import { SaveFooter } from "@/components/shell/save-footer";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Combobox, timeZoneOptions } from "@/components/ui/combobox";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { type ActionState, idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import type { ScheduleForm } from "../schemas";
import { type Range, weeklyHours, weeklyMinutes } from "../week";
import { DateOverrides } from "./date-overrides";
import { SCHEDULE_FIELD_CLASS } from "./new-schedule-form";
import { WeeklyHours } from "./weekly-hours";

const FORM_ID = "schedule-form";

/**
 * One schedule as a configuration page: the path ("Availability / <name>") in the top bar with a ⋮
 * (make default, troubleshooter, delete), then one column: a quiet line (default, usage), the name
 * and time zone side by side (stacked on a phone), the weekly hours, the date overrides. Everything
 * is saved at once from the footer's Save (⌘↵), which also says when there are unsaved changes.
 *
 * A team's schedule uses the same editor in its team mode (`team`): the path leads through the
 * team to the schedule, there is no default to set and no troubleshooter.
 */
export function ScheduleEditor(props: {
  initial: ScheduleForm;
  isDefault: boolean;
  timeZones: string[];
  weekStart: number;
  /** Event types booking against this schedule. */
  eventTypeCount: number;
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  /** Absent for a team schedule: a team has no default schedule. */
  setDefault?: () => Promise<void>;
  remove: () => Promise<void>;
  /** A team's schedule: the path before its name and the delete confirmation's text. */
  team?: { crumbs: Crumb[]; deleteBody: string; listHref: string };
}) {
  const t = useTranslations("availability.editor");
  const st = useServerText();
  const [form, setForm] = useState<ScheduleForm>(props.initial);
  const [saved, setSaved] = useState<ScheduleForm>(props.initial);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, startTransition] = useTransition();
  const [state, action, pending] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await props.action(prev, formData);
    if (result.status === "success") setSaved(JSON.parse(String(formData.get("payload"))) as ScheduleForm);
    return result;
  }, idle);
  const errors = state.fieldErrors ?? {};
  const fieldError = (key: string) => (errors[key] ? st(errors[key]) : undefined);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);

  const setOverride = (date: string, ranges: Range[] | null) =>
    setForm((f) => ({
      ...f,
      overrides:
        ranges === null
          ? f.overrides.filter((o) => o.date !== date)
          : [...f.overrides.filter((o) => o.date !== date), { date, ranges }].toSorted((a, b) =>
              a.date.localeCompare(b.date),
            ),
    }));
  const { setDefault, team } = props;
  const minutes = weeklyMinutes(form.rules);
  const about = [props.isDefault && t("defaultSchedule"), t("usedBy", { count: props.eventTypeCount })]
    .filter(Boolean)
    .join(" · ");

  // The footer's note: a refused save or unsaved changes (each with Discard while there are changes), else the last save.
  const refused = state.status === "error" && state.message ? st(state.message) : null;
  const discard = dirty && (
    <>
      {" · "}
      <button
        type="button"
        onClick={() => setForm(saved)}
        className="underline underline-offset-2 hover:text-foreground"
      >
        {t("discard")}
      </button>
    </>
  );
  const note = pending ? null : refused ? (
    <>
      <span className="text-destructive">{refused}</span>
      {discard}
    </>
  ) : dirty ? (
    <>
      {t("unsaved")}
      {discard}
    </>
  ) : state.status === "success" && state.message ? (
    <span role="status">{st(state.message)}</span>
  ) : null;

  return (
    <PageFrame
      kind="form"
      header={
        <PageHeader
          crumbs={[...(team?.crumbs ?? []), { label: saved.name }]}
          actions={
            <TopBarMenu>
              {setDefault && (
                <DropdownMenuItem disabled={props.isDefault || busy} onSelect={() => startTransition(() => setDefault())}>
                  {t("setDefault")}
                </DropdownMenuItem>
              )}
              {!team && (
                <DropdownMenuItem asChild>
                  <Link href="/availability/troubleshoot">{t("troubleshooter")}</Link>
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={props.isDefault} onSelect={() => setConfirmDelete(true)}>
                {t("delete")}
              </DropdownMenuItem>
            </TopBarMenu>
          }
        />
      }
      footer={<SaveFooter form={FORM_ID} label={t("save")} dirty={dirty} saving={pending} note={note} cancel={{ href: team?.listHref ?? "/availability", label: t("cancel") }} />}
    >
      <form id={FORM_ID} action={action} onSubmit={submitWithoutReset(action)} className="flex min-w-0 flex-col gap-8">
        <input type="hidden" name="payload" value={JSON.stringify(form)} />
        <p className="-mb-4 text-[13px] text-muted-foreground">{about}</p>
        {state.status === "error" && state.message && Object.keys(errors).length > 0 && (
          <Alert variant="destructive">
            <AlertDescription>
              {st(state.message)}
              <ul className="mt-1 list-disc pl-5">
                {Object.entries(errors).map(([key, message]) => (
                  <li key={key}>{st(message)}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        <div className="grid gap-3.5 medium:grid-cols-2">
          <ConfigField name="schedule-name" label={t("name")} error={fieldError("name")}>
            <Input
              id="schedule-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
              maxLength={100}
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? "schedule-name-error" : undefined}
              className={SCHEDULE_FIELD_CLASS}
            />
          </ConfigField>
          <ConfigField name="schedule-time-zone" label={t("timeZone")} error={fieldError("timeZone")}>
            <Combobox
              id="schedule-time-zone"
              options={timeZoneOptions(props.timeZones, form.timeZone)}
              value={form.timeZone}
              onValueChange={(timeZone) => setForm({ ...form, timeZone })}
              searchPlaceholder={t("searchTimeZones")}
              aria-invalid={errors.timeZone ? true : undefined}
              aria-describedby={errors.timeZone ? "schedule-time-zone-error" : undefined}
              className={SCHEDULE_FIELD_CLASS}
            />
          </ConfigField>
        </div>
        <ConfigSection
          id="weekly-hours"
          title={t("weeklyHours")}
          description={minutes > 0 ? t("hoursPerWeek", { hours: weeklyHours(minutes) }) : t("noHours")}
        >
          <WeeklyHours
            labelledBy="weekly-hours"
            rules={form.rules}
            weekStart={props.weekStart}
            onRulesChange={(update) => setForm((f) => ({ ...f, rules: update(f.rules) }))}
          />
        </ConfigSection>
        <DateOverrides overrides={form.overrides} weekStart={props.weekStart} onOverrideChange={setOverride} />
        <p className="text-[13px] text-muted-foreground">{t("footnote")}</p>
      </form>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteTitle", { name: saved.name })}</AlertDialogTitle>
            <AlertDialogDescription>{team?.deleteBody ?? t("deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => startTransition(() => props.remove())}>
              {t("deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageFrame>
  );
}
