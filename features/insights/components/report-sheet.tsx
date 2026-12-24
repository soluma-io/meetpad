"use client";

import { Download } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { CONFIG_FIELD_CLASS, ConfigField } from "@/components/config-fields";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { DatePicker } from "@/components/ui/date-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { defaultRange, isRoutingReport, rangeProblem, type ReportKind, reportKinds, reportPath, reportQuery } from "../report";

const FORM_ID = "report-form";
/** Radix Select items need a value; this one is "all". */
const ALL = "__all";

export type ReportScope = { teamId: string | null; teamName: string | null };
type Option = { id: string; name: string };

/**
 * Download a report (INS-004): a CSV of the person's own bookings or, for a team they may report on, the
 * team's, by time, event type or member, and routing. Download sends a plain GET to `/api/insights/<kind>`:
 * the file downloads and the sheet stays. Before JavaScript the form still sends the first report for the
 * last 30 days. The choices come from the page, which offers only what the download lets this person see.
 */
export function ReportSheet({ closeHref, scope, today, zone, weekStartsOn, eventTypes, members, forms }: {
  closeHref: string;
  scope: ReportScope;
  /** `yyyy-MM-dd` in the person's time zone. */
  today: string;
  /** The person's time zone, as the page names it. */
  zone: string;
  weekStartsOn?: number;
  eventTypes: Option[];
  members: Option[];
  forms: Option[];
}) {
  const t = useTranslations("bookings.report");
  const kinds = reportKinds(scope.teamId !== null, forms.length > 0);
  const [values, setValues] = useState({ kind: kinds[0] as ReportKind, ...defaultRange(today), memberId: "", eventTypeId: "", formId: "" });
  const [checked, setChecked] = useState(false);
  const set = (patch: Partial<typeof values>) => setValues((v) => ({ ...v, ...patch }));
  const problem = checked ? rangeProblem(values.from, values.to) : null;
  const routing = isRoutingReport(values.kind);
  const query = reportQuery({ ...values, teamId: scope.teamId });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    setChecked(true);
    if (rangeProblem(values.from, values.to)) event.preventDefault();
  };

  const select = (id: string, label: string, value: string, onPick: (value: string) => void, options: Option[], all: string, hint?: string) => (
    <ConfigField name={id} label={label} hint={hint}>
      <Select value={value || ALL} onValueChange={(v) => onPick(v === ALL ? "" : v)}>
        <SelectTrigger id={id} className={cn(CONFIG_FIELD_CLASS, "data-[size=default]:h-8 max-medium:data-[size=default]:h-10")} aria-describedby={hint ? `${id}-hint` : undefined}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{all}</SelectItem>
          {options.map((o) => (
            <SelectItem key={o.id} value={o.id}>
              {o.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </ConfigField>
  );

  const day = (key: "from" | "to", label: string) => {
    const error = problem?.field === key ? t(`range.${problem.problem}`) : undefined;
    const id = `report-${key}`;
    return (
      <ConfigField name={id} label={label} error={error}>
        <DatePicker
          id={id}
          value={values[key]}
          onValueChange={(v) => set({ [key]: v })}
          weekStartsOn={weekStartsOn}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
      </ConfigField>
    );
  };

  return (
    <ShellSheet
      icon={Download}
      title={t("title")}
      closeHref={closeHref}
      footer={{ action: <SheetAction form={FORM_ID}>{t("download")}</SheetAction> }}
    >
      <form id={FORM_ID} method="get" action={reportPath(values.kind)} onSubmit={onSubmit} className="flex flex-col gap-4" data-testid="report-form">
        {query.map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <p className="text-sm text-muted-foreground">
          {scope.teamName ? t("introTeam", { team: scope.teamName, zone }) : t("introOwn", { zone })}
        </p>
        <ConfigField name="report-kind" label={t("kind")} hint={t(`hints.${values.kind}`)}>
          <Select value={values.kind} onValueChange={(kind) => set({ kind: kind as ReportKind })}>
            <SelectTrigger id="report-kind" className={cn(CONFIG_FIELD_CLASS, "data-[size=default]:h-8 max-medium:data-[size=default]:h-10")} aria-describedby="report-kind-hint">
              <SelectValue>{t(`kinds.${values.kind}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {kinds.map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {t(`kinds.${kind}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ConfigField>
        {day("from", t("from"))}
        {day("to", t("to"))}
        {!routing && eventTypes.length > 0 && select("report-event-type", t("eventType"), values.eventTypeId, (eventTypeId) => set({ eventTypeId }), eventTypes, t("allEventTypes"))}
        {!routing && scope.teamId && members.length > 0 && select("report-member", t("member"), values.memberId, (memberId) => set({ memberId }), members, t("everyone"), t("memberHint"))}
        {routing && select("report-form-id", t("form"), values.formId, (formId) => set({ formId }), forms, t("allForms"))}
      </form>
    </ShellSheet>
  );
}
