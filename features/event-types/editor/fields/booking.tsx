"use client";

import { useLocale, useTranslations } from "next-intl";
import { FormField } from "@/components/form-field";
import { FieldRow } from "@/components/section-layout";
import { Combobox, timeZoneOptions } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { weekdayName } from "@/features/settings/display";
import { useTimeZones } from "@/lib/use-time-zones";
import { PaymentSettings } from "../../components/payment-settings";
import { QuestionsEditor } from "../../components/questions-editor";
import { EVENT_NAME_VARIABLES, type Question } from "../../schemas";
import { useEditorState, useLock } from "../state";
import { SettingSwitch, NumberInput, OptionalNumberInput } from "./controls";

/** The default name of a calendar event (a title is data, so it stays English). */
export const DEFAULT_EVENT_NAME = "{event} between {host} and {attendee}";

/** Radix SelectItem values must be non-empty; stands in for "Off". */
const OFF = "__off";

/** The days a week may start on, as in a person's own settings. */
const WEEK_START_DAYS = [0, 1, 6] as const;
/** Radix SelectItem values must be non-empty; stands in for "as the host has it". */
const HOST = "__host";

/** Booking form: one name field or two, the questions after name and email, and how many guests a booker may add. */
export function BookingFormFields() {
  const { form, set, errors } = useEditorState();
  const lock = useLock();
  const t = useTranslations("eventTypes");
  return (
    <>
      <FieldRow label={t("bookingForm.splitName")} hint={t("bookingForm.splitNameHint")}>
        <SettingSwitch id="splitName" label={t("bookingForm.splitNameLabel")} checked={Boolean(form.splitName)} onChange={(v) => set({ splitName: v })} lock={lock("splitName")} />
      </FieldRow>
      <div className="border-b border-border">
        <QuestionsEditor questions={(form.questions ?? []) as Question[]} onChange={(questions) => set({ questions })} errors={errors} lock={lock("questions")} />
      </div>
      <FieldRow label={t("limits.maxGuests")} htmlFor="maxGuests" error={errors.maxGuests} hint={t("bookingForm.guestsHint")}>
        <NumberInput id="maxGuests" min={0} max={10} value={form.maxGuests} onChange={(v) => set({ maxGuests: v })} invalid={Boolean(errors.maxGuests)} lock={lock("maxGuests", "maxGuests-hint")} />
      </FieldRow>
    </>
  );
}

/** Confirmation: the calendar event's name and where the booker goes after booking. */
export function ConfirmationFields() {
  const { form, set, errors } = useEditorState();
  const lock = useLock();
  const t = useTranslations("eventTypes.policies");
  return (
    <>
      <FieldRow
        label={t("eventName")}
        htmlFor="eventNameTemplate"
        hint={t("eventNameHint", { variables: EVENT_NAME_VARIABLES.join(" "), template: DEFAULT_EVENT_NAME })}
        error={errors.eventNameTemplate}
      >
        <Input
          id="eventNameTemplate"
          maxLength={200}
          placeholder={DEFAULT_EVENT_NAME}
          value={form.eventNameTemplate ?? ""}
          onChange={(e) => set({ eventNameTemplate: e.target.value || null })}
          {...lock("eventNameTemplate", "eventNameTemplate-hint")}
        />
      </FieldRow>
      <FieldRow label={t("redirect")} htmlFor="redirectUrl" hint={t("redirectHint")} error={errors.redirectUrl}>
        <Input
          id="redirectUrl"
          type="url"
          value={form.redirectUrl ?? ""}
          aria-invalid={errors.redirectUrl ? true : undefined}
          onChange={(e) => set({ redirectUrl: e.target.value || null })}
          {...lock("redirectUrl", "redirectUrl-hint")}
        />
        {form.redirectUrl && (
          <SettingSwitch
            id="redirectForwardParams"
            label={t("redirectForward")}
            hint={t("redirectForwardHint")}
            checked={Boolean(form.redirectForwardParams)}
            onChange={(v) => set({ redirectForwardParams: v })}
            lock={lock("redirectForwardParams")}
          />
        )}
      </FieldRow>
      <FieldRow label={t("replyTo")} htmlFor="replyToEmail" hint={t("replyToHint")} error={errors.replyToEmail}>
        <Input
          id="replyToEmail"
          type="email"
          autoComplete="off"
          value={form.replyToEmail ?? ""}
          aria-invalid={errors.replyToEmail ? true : undefined}
          onChange={(e) => set({ replyToEmail: e.target.value || null })}
          {...lock("replyToEmail", "replyToEmail-hint")}
        />
      </FieldRow>
    </>
  );
}

/** Appearance: the layout the booking page opens in, the first day of its week, and the time zone times are shown in. */
export function AppearanceFields() {
  const { form, set, errors } = useEditorState();
  const lock = useLock();
  const t = useTranslations("eventTypes");
  const locale = useLocale();
  const timeZones = useTimeZones();
  return (
    <>
      <FieldRow label={t("appearance.defaultLayout")} htmlFor="defaultLayout" hint={t.rich("appearance.layoutsBody", { code: (chunks) => <code className="whitespace-nowrap">{chunks}</code> })} error={errors.defaultLayout}>
        <Select value={form.defaultLayout ?? "month"} onValueChange={(value) => set({ defaultLayout: value === "month" ? null : (value as "week" | "column") })}>
          <SelectTrigger id="defaultLayout" className="w-full" {...lock("defaultLayout", "defaultLayout-hint")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="month">{t("appearance.layoutMonth")}</SelectItem>
            <SelectItem value="week">{t("appearance.layoutWeek")}</SelectItem>
            <SelectItem value="column">{t("appearance.layoutColumn")}</SelectItem>
          </SelectContent>
        </Select>
      </FieldRow>
      <FieldRow label={t("appearance.weekStart")} htmlFor="weekStart" error={errors.weekStart}>
        <Select value={form.weekStart == null ? HOST : String(form.weekStart)} onValueChange={(value) => set({ weekStart: value === HOST ? null : Number(value) })}>
          <SelectTrigger id="weekStart" className="w-full" {...lock("weekStart")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={HOST}>{t("appearance.weekStartHost")}</SelectItem>
            {WEEK_START_DAYS.map((day) => (
              <SelectItem key={day} value={String(day)}>
                {weekdayName(day, locale)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldRow>
      <FieldRow label={t("policies.showTimeZone")} htmlFor="lockTimeZone" hint={t("policies.showTimeZoneHint")} error={errors.lockTimeZone}>
        <Combobox
          id="lockTimeZone"
          options={[{ value: "", label: t("policies.inviteeTimeZone") }, ...timeZoneOptions(timeZones, form.lockTimeZone)]}
          value={form.lockTimeZone ?? ""}
          onValueChange={(value) => set({ lockTimeZone: value || null })}
          searchPlaceholder={t("policies.searchTimeZones")}
          aria-invalid={errors.lockTimeZone ? true : undefined}
          {...lock("lockTimeZone", "lockTimeZone-hint")}
        />
      </FieldRow>
    </>
  );
}

/** Payments & seats: the price and refunds (PAY-002/004), and seats per time for group events (EVT-012). */
export function PaymentsFields() {
  const { form, set, errors, config } = useEditorState();
  const t = useTranslations("eventTypes.advanced");
  return (
    <>
      <PaymentSettings form={form} set={set} errors={errors} available={config.paymentsAvailable} />
      {!config.team && (
        <FieldRow label={t("seats")} htmlFor="seatsPerSlot" hint={t("seatsHint")} error={errors.seatsPerSlot}>
          <OptionalNumberInput id="seatsPerSlot" min={1} max={1000} value={form.seatsPerSlot} onChange={(v) => set({ seatsPerSlot: v })} invalid={Boolean(errors.seatsPerSlot)} />
          {form.seatsPerSlot ? (
            <SettingSwitch id="seatsShowAttendees" label={t("seatsShow")} checked={Boolean(form.seatsShowAttendees)} onChange={(v) => set({ seatsShowAttendees: v })} />
          ) : null}
        </FieldRow>
      )}
    </>
  );
}

/** Recurring: whether a booker can book a weekly or monthly series, and how long it may be (EVT-013). */
export function RecurringFields() {
  const { form, set, errors } = useEditorState();
  const t = useTranslations("eventTypes.advanced");
  return (
    <FieldRow label={t("recurring")} htmlFor="recurringFrequency" error={errors.recurringFrequency}>
      <Select
        value={form.recurringFrequency ?? OFF}
        onValueChange={(value) => {
          const v = value === OFF ? null : (value as "weekly" | "monthly");
          set({ recurringFrequency: v, recurringMaxCount: v ? (form.recurringMaxCount ?? 4) : null });
        }}
      >
        <SelectTrigger id="recurringFrequency" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={OFF}>{t("off")}</SelectItem>
          <SelectItem value="weekly">{t("weekly")}</SelectItem>
          <SelectItem value="monthly">{t("monthly")}</SelectItem>
        </SelectContent>
      </Select>
      {form.recurringFrequency && (
        <FormField label={t("maxOccurrences")} htmlFor="recurringMaxCount" error={errors.recurringMaxCount}>
          <OptionalNumberInput id="recurringMaxCount" min={2} max={52} value={form.recurringMaxCount} onChange={(v) => set({ recurringMaxCount: v })} invalid={Boolean(errors.recurringMaxCount)} />
        </FormField>
      )}
    </FieldRow>
  );
}
