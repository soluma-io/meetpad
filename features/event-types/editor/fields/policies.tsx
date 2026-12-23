"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { FormField } from "@/components/form-field";
import { FieldRow } from "@/components/section-layout";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { EventTypeFormInput } from "../../schemas";
import type { LockProps } from "../managed";
import { type NoticeUnit, useEditorState, useLock } from "../state";
import { SettingSwitch, NumberInput, OptionalNumberInput } from "./controls";

type Limits = NonNullable<EventTypeFormInput["bookingLimits"]>;
const PERIODS = [
  ["day", "perDay"],
  ["week", "perWeek"],
  ["month", "perMonth"],
  ["year", "perYear"],
] as const;

function LimitsFields({ idPrefix, legend, unit, value, onChange, lock }: {
  idPrefix: string;
  legend: string;
  unit: string;
  value: Limits;
  onChange: (v: Limits) => void;
  lock: LockProps;
}) {
  const t = useTranslations("eventTypes.limits");
  return (
    <FieldRow label={legend}>
      <div role="group" aria-label={legend} className="grid grid-cols-2 gap-3">
        {PERIODS.map(([period, key]) => (
          <FormField key={period} label={t(key, { unit })} htmlFor={`${idPrefix}-${period}`}>
            <Input
              id={`${idPrefix}-${period}`}
              type="number"
              min={1}
              value={value[period] ?? ""}
              onChange={(e) => {
                const { [period]: _drop, ...rest } = value;
                onChange(e.target.value === "" ? rest : { ...rest, [period]: Number(e.target.value) });
              }}
              {...lock}
            />
          </FormField>
        ))}
      </div>
    </FieldRow>
  );
}

/** Limits & buffers: the time around a booking, how soon and how far ahead, and how often (EVT-005/010). */
export function LimitsSectionFields() {
  const { form, set, errors, notice, setNotice } = useEditorState();
  const lock = useLock();
  const t = useTranslations("eventTypes");
  return (
    <>
      <FieldRow label={t("limits.buffers")} hint={t("limits.buffersHint")}>
        <div className="grid grid-cols-2 gap-3">
          <FormField label={t("limits.bufferBefore")} htmlFor="bufferBefore" error={errors.bufferBeforeMinutes}>
            <NumberInput id="bufferBefore" min={0} max={240} step={5} className="w-full" value={form.bufferBeforeMinutes} onChange={(v) => set({ bufferBeforeMinutes: v })} invalid={Boolean(errors.bufferBeforeMinutes)} lock={lock("bufferBeforeMinutes")} />
          </FormField>
          <FormField label={t("limits.bufferAfter")} htmlFor="bufferAfter" error={errors.bufferAfterMinutes}>
            <NumberInput id="bufferAfter" min={0} max={240} step={5} className="w-full" value={form.bufferAfterMinutes} onChange={(v) => set({ bufferAfterMinutes: v })} invalid={Boolean(errors.bufferAfterMinutes)} lock={lock("bufferAfterMinutes")} />
          </FormField>
        </div>
      </FieldRow>
      <FieldRow label={t("limits.notice")} htmlFor="notice" error={errors.minNoticeMinutes}>
        <div className="flex gap-2">
          <NumberInput id="notice" min={0} value={notice.value} onChange={(v) => setNotice({ ...notice, value: v })} invalid={Boolean(errors.minNoticeMinutes)} lock={lock("minNoticeMinutes")} />
          <Select value={notice.unit} onValueChange={(unit) => setNotice({ ...notice, unit: unit as NoticeUnit })}>
            <SelectTrigger aria-label={t("limits.noticeUnit")} className="w-28 shrink-0" {...lock("minNoticeMinutes")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="minutes">{t("limits.unitMinutes")}</SelectItem>
              <SelectItem value="hours">{t("limits.unitHours")}</SelectItem>
              <SelectItem value="days">{t("limits.unitDays")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </FieldRow>
      <FieldRow label={t("duration.interval")} htmlFor="interval" error={errors.slotIntervalMinutes} hint={t("duration.intervalHint")}>
        <OptionalNumberInput id="interval" min={5} max={720} step={5} value={form.slotIntervalMinutes} onChange={(v) => set({ slotIntervalMinutes: v })} invalid={Boolean(errors.slotIntervalMinutes)} lock={lock("slotIntervalMinutes", "interval-hint")} />
      </FieldRow>
      <FieldRow label={t("limits.bookable")} htmlFor="horizonType" error={errors.horizonType}>
        <Select
          value={form.horizonType}
          onValueChange={(value) => set({ horizonType: value as EventTypeFormInput["horizonType"], horizonDays: form.horizonDays ?? 60 })}
        >
          <SelectTrigger id="horizonType" className="w-full" {...lock("horizonType")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="rolling_days">{t("limits.horizonRollingDays")}</SelectItem>
            <SelectItem value="rolling_business_days">{t("limits.horizonBusinessDays")}</SelectItem>
            <SelectItem value="date_range">{t("limits.horizonRange")}</SelectItem>
            <SelectItem value="unlimited">{t("limits.horizonUnlimited")}</SelectItem>
          </SelectContent>
        </Select>
        {(form.horizonType === "rolling_days" || form.horizonType === "rolling_business_days") && (
          <FormField label={t("limits.days")} htmlFor="horizonDays" error={errors.horizonDays}>
            <OptionalNumberInput id="horizonDays" min={1} max={730} value={form.horizonDays} onChange={(v) => set({ horizonDays: v })} invalid={Boolean(errors.horizonDays)} lock={lock("horizonDays")} />
          </FormField>
        )}
        {form.horizonType === "date_range" && (
          <div className="grid grid-cols-2 gap-3">
            <FormField label={t("limits.from")} htmlFor="rangeStart" error={errors.rangeStart}>
              <DatePicker
                id="rangeStart"
                value={form.rangeStart ?? ""}
                onValueChange={(value) => set({ rangeStart: value || null })}
                max={form.rangeEnd ?? undefined}
                aria-invalid={errors.rangeStart ? true : undefined}
                {...lock("rangeStart")}
              />
            </FormField>
            <FormField label={t("limits.to")} htmlFor="rangeEnd" error={errors.rangeEnd}>
              <DatePicker
                id="rangeEnd"
                value={form.rangeEnd ?? ""}
                onValueChange={(value) => set({ rangeEnd: value || null })}
                min={form.rangeStart ?? undefined}
                aria-invalid={errors.rangeEnd ? true : undefined}
                {...lock("rangeEnd")}
              />
            </FormField>
          </div>
        )}
      </FieldRow>
      <LimitsFields idPrefix="limit-bookings" legend={t("limits.frequency")} unit={t("limits.unitBookings")} value={form.bookingLimits ?? {}} onChange={(v) => set({ bookingLimits: v })} lock={lock("bookingLimits")} />
      <LimitsFields idPrefix="limit-minutes" legend={t("limits.totalTime")} unit={t("limits.unitMinutesTitle")} value={form.durationLimits ?? {}} onChange={(v) => set({ durationLimits: v })} lock={lock("durationLimits")} />
      <FieldRow label={t("limits.perBooker")} htmlFor="maxActiveBookingsPerBooker" hint={t("limits.perBookerHint")} error={errors.maxActiveBookingsPerBooker}>
        <OptionalNumberInput
          id="maxActiveBookingsPerBooker"
          min={1}
          max={100}
          value={form.maxActiveBookingsPerBooker}
          onChange={(v) => set({ maxActiveBookingsPerBooker: v })}
          invalid={Boolean(errors.maxActiveBookingsPerBooker)}
        />
      </FieldRow>
      <FieldRow label={t("limits.firstSlot")}>
        <SettingSwitch id="onlyFirstSlot" label={t("limits.firstSlotOnly")} hint={t("limits.firstSlotHint")} checked={Boolean(form.onlyFirstSlot)} onChange={(v) => set({ onlyFirstSlot: v })} lock={lock("onlyFirstSlot")} />
      </FieldRow>
    </>
  );
}

const hours = (minutes: number | null | undefined) => (minutes ? minutes / 60 : null);
const minutesOf = (value: number | null) => (value === null ? null : Math.round(value * 60));

const REASON_MODES = [
  ["none", "reasonNone"],
  ["attendee", "reasonAttendee"],
  ["host", "reasonHost"],
  ["both", "reasonBoth"],
] as const;

/** Reschedule & cancel: whether bookers may change a booking themselves, until when (EVT-016), and who must say why they cancel. */
export function RescheduleFields() {
  const { form, set, errors } = useEditorState();
  const lock = useLock();
  const t = useTranslations("eventTypes.policies");
  return (
    <>
      <FieldRow label={t("cancelling")}>
        <SettingSwitch id="disableCancelling" label={t("noCancel")} checked={Boolean(form.disableCancelling)} onChange={(v) => set({ disableCancelling: v })} lock={lock("disableCancelling")} />
        <SettingSwitch id="disableRescheduling" label={t("noReschedule")} checked={Boolean(form.disableRescheduling)} onChange={(v) => set({ disableRescheduling: v })} lock={lock("disableRescheduling")} />
      </FieldRow>
      <FieldRow label={t("cutoff")} htmlFor="cancelCutoff" hint={t("cutoffHint")} error={errors.cancelCutoffMinutes}>
        <OptionalNumberInput id="cancelCutoff" min={1} value={hours(form.cancelCutoffMinutes)} onChange={(v) => set({ cancelCutoffMinutes: minutesOf(v) })} invalid={Boolean(errors.cancelCutoffMinutes)} lock={lock("cancelCutoffMinutes", "cancelCutoff-hint")} />
      </FieldRow>
      <FieldRow label={t("rescheduleCutoff")} htmlFor="rescheduleCutoff" hint={t("rescheduleCutoffHint")} error={errors.rescheduleCutoffMinutes}>
        <OptionalNumberInput
          id="rescheduleCutoff"
          min={1}
          max={720}
          disabled={Boolean(form.disableRescheduling)}
          value={hours(form.rescheduleCutoffMinutes)}
          onChange={(v) => set({ rescheduleCutoffMinutes: minutesOf(v) })}
          invalid={Boolean(errors.rescheduleCutoffMinutes)}
          lock={lock("rescheduleCutoffMinutes", "rescheduleCutoff-hint")}
        />
      </FieldRow>
      <FieldRow label={t("reasonLabel")} htmlFor="cancellationReasonRequired" error={errors.cancellationReasonRequired}>
        <Select
          value={form.cancellationReasonRequired ?? "none"}
          onValueChange={(value) => set({ cancellationReasonRequired: value as (typeof REASON_MODES)[number][0] })}
        >
          <SelectTrigger id="cancellationReasonRequired" className="w-full" {...lock("cancellationReasonRequired")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {REASON_MODES.map(([value, key]) => (
              <SelectItem key={value} value={value}>
                {t(key)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldRow>
    </>
  );
}

type DomainRule = NonNullable<EventTypeFormInput["emailDomainRule"]>;
const ANY = "__any";

/** Who may book by their email's domain (EVT-022): anyone, only these, or anyone but these. */
function EmailDomains() {
  const { form, set, errors } = useEditorState();
  const lock = useLock();
  const t = useTranslations("eventTypes.privacy");
  const rule = form.emailDomainRule ?? null;
  const [text, setText] = useState(rule?.domains.join("\n") ?? "");
  const [mode, setMode] = useState<DomainRule["mode"] | null>(rule?.mode ?? null);
  const apply = (nextMode: DomainRule["mode"] | null, nextText: string) => {
    const domains = nextText.split(/[\s,;]+/).map((d) => d.trim()).filter(Boolean);
    set({ emailDomainRule: nextMode ? { mode: nextMode, domains } : null });
  };
  const domainError = Object.entries(errors).find(([key]) => key.startsWith("emailDomainRule"))?.[1];
  return (
    <>
      <FieldRow label={t("domains")} htmlFor="emailDomainMode" error={domainError}>
        <Select
          value={mode ?? ANY}
          onValueChange={(value) => {
            const next = value === ANY ? null : (value as DomainRule["mode"]);
            setMode(next);
            apply(next, text);
          }}
        >
          <SelectTrigger id="emailDomainMode" className="w-full" {...lock("emailDomainRule")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>{t("domainsAny")}</SelectItem>
            <SelectItem value="allow">{t("domainsAllow")}</SelectItem>
            <SelectItem value="block">{t("domainsBlock")}</SelectItem>
          </SelectContent>
        </Select>
      </FieldRow>
      {mode && (
        <FieldRow label={t("domainsList")} htmlFor="emailDomains" hint={t("domainsHint")}>
          <Textarea
            id="emailDomains"
            className="min-h-20"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              apply(mode, e.target.value);
            }}
            {...lock("emailDomainRule", "emailDomains-hint")}
          />
        </FieldRow>
      )}
    </>
  );
}

/**
 * Privacy & security: confirming bookings first (EVT-011), who may book, what the booker learns
 * about the organizer, and booking only through single-use links (EVT-015). The links themselves
 * are listed under it (the section's page adds them).
 */
export function PrivacyFields() {
  const { form, set, errors, config } = useEditorState();
  const lock = useLock();
  const t = useTranslations("eventTypes");
  return (
    <>
      <FieldRow label={t("advanced.confirmation")}>
        <SettingSwitch
          id="requiresConfirmation"
          label={t("advanced.requires")}
          hint={t("advanced.requiresHint")}
          checked={Boolean(form.requiresConfirmation)}
          onChange={(v) => set({ requiresConfirmation: v })}
          lock={lock("requiresConfirmation")}
        />
      </FieldRow>
      {/* Only when confirming is on: a row of its own, its hint under its label like every row's. */}
      {form.requiresConfirmation && (
        <FieldRow label={t("advanced.threshold")} htmlFor="confirmationThreshold" hint={t("advanced.thresholdHint")} error={errors.confirmationThresholdMinutes}>
          <OptionalNumberInput
            id="confirmationThreshold"
            min={1}
            value={hours(form.confirmationThresholdMinutes)}
            onChange={(v) => set({ confirmationThresholdMinutes: minutesOf(v) })}
            invalid={Boolean(errors.confirmationThresholdMinutes)}
            lock={lock("confirmationThresholdMinutes", "confirmationThreshold-hint")}
          />
        </FieldRow>
      )}
      <EmailDomains />
      <FieldRow label={t("privacy.bookerEmail")}>
        <SettingSwitch
          id="requiresBookerEmailVerification"
          label={t("privacy.verifyEmail")}
          hint={t("privacy.verifyEmailHint")}
          checked={Boolean(form.requiresBookerEmailVerification)}
          onChange={(v) => set({ requiresBookerEmailVerification: v })}
          lock={lock("requiresBookerEmailVerification")}
        />
      </FieldRow>
      <FieldRow label={t("privacy.organizer")}>
        <SettingSwitch
          id="hideOrganizerEmail"
          label={t("privacy.hideOrganizerEmail")}
          hint={t("privacy.hideOrganizerEmailHint")}
          checked={Boolean(form.hideOrganizerEmail)}
          onChange={(v) => set({ hideOrganizerEmail: v })}
          lock={lock("hideOrganizerEmail")}
        />
      </FieldRow>
      <FieldRow label={t("privacy.calendarEvent")}>
        <SettingSwitch
          id="hideCalendarNotes"
          label={t("privacy.hideCalendarNotes")}
          hint={t("privacy.hideCalendarNotesHint")}
          checked={Boolean(form.hideCalendarNotes)}
          onChange={(v) => set({ hideCalendarNotes: v })}
          lock={lock("hideCalendarNotes")}
        />
      </FieldRow>
      {!config.team && (
        <FieldRow label={t("advanced.bookingLinks")}>
          <SettingSwitch
            id="linkOnly"
            label={t("advanced.linkOnly")}
            hint={t("privacy.linkOnlyHint")}
            checked={Boolean(form.linkOnly)}
            onChange={(v) => set({ linkOnly: v })}
          />
        </FieldRow>
      )}
    </>
  );
}
