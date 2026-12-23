"use client";

import { useTranslations } from "next-intl";
import { CONFIG_FIELD_CLASS, ConfigField, lockProps } from "@/components/config-fields";
import { ConfigSection } from "@/components/config-page";
import { Input } from "@/components/ui/input";
import type { Autosave } from "@/lib/use-autosave";

/**
 * Settings > Limits (TEAM-017): how many bookings and how many booked minutes each host may take
 * per day, week, month and year, across all of the team's event types. The same period rows as
 * an event type's limits; saved with the Settings tab's footer, and an empty field means no limit.
 */

export const PERIODS = ["day", "week", "month", "year"] as const;
type Period = (typeof PERIODS)[number];
export type PeriodLimits = Partial<Record<Period, number>>;
export type TeamLimitsValue = { bookingLimits: PeriodLimits; durationLimits: PeriodLimits };

const KINDS = ["bookingLimits", "durationLimits"] as const;
type Kind = (typeof KINDS)[number];
/** One field per kind and period, named as the server names its errors ("bookingLimits.day"). */
export type LimitField = `${Kind}.${Period}`;
export type LimitValues = Record<LimitField, string>;

/** The largest value the server takes for each period. */
export const LIMIT_MAX: Record<Period, number> = { day: 10_000, week: 10_000, month: 100_000, year: 1_000_000 };

const fieldsOf = (kind: Kind) => PERIODS.map((period) => `${kind}.${period}` as const);

/** The saved limits as the fields' text. */
export function limitsToValues(limits: TeamLimitsValue): LimitValues {
  const out = {} as LimitValues;
  for (const kind of KINDS) for (const period of PERIODS) out[`${kind}.${period}`] = limits[kind][period]?.toString() ?? "";
  return out;
}

/** The fields' text as limits; the first field that is not empty and not a whole number in range is named. */
export function valuesToLimits(values: LimitValues): { ok: true; limits: TeamLimitsValue } | { ok: false; field: LimitField; max: number } {
  const limits: TeamLimitsValue = { bookingLimits: {}, durationLimits: {} };
  for (const kind of KINDS) {
    for (const period of PERIODS) {
      const field = `${kind}.${period}` as const;
      const text = values[field].trim();
      if (text === "") continue;
      const value = Number(text);
      if (!/^\d+$/.test(text) || value < 1 || value > LIMIT_MAX[period]) return { ok: false, field, max: LIMIT_MAX[period] };
      limits[kind][period] = value;
    }
  }
  return { ok: true, limits };
}

/**
 * One of the fields that hold the limits. A text field, not a number field: a browser hands on "" for
 * text a number field cannot read ("5-"), which would be saved as no limit instead of refused.
 */
function LimitInput<V extends LimitValues>({ form, field, label, lockedBy }: { form: Autosave<V>; field: LimitField; label: string; lockedBy?: string }) {
  const error = form.errors[field];
  return (
    <ConfigField name={field} label={label} error={error}>
      <Input
        id={field}
        name={field}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={form.values[field]}
        onChange={(e) => form.set(field, e.target.value as V[LimitField], { debounce: true })}
        onBlur={() => form.flush(field)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${field}-error` : undefined}
        className={CONFIG_FIELD_CLASS}
        {...lockProps(field, { lockedBy }, undefined, error)}
      />
    </ConfigField>
  );
}

/**
 * The Limits section, bound to the team's Settings form (saved from the page's footer). A person's own
 * limits (Availability > Limits) are the same fields under their own words and heading.
 */
export function TeamLimitsSection<V extends LimitValues>({ form, namespace = "teams.limits", headingId = "team-limits-heading", lockedBy }: {
  form: Autosave<V>;
  namespace?: "teams.limits" | "availability.limits";
  headingId?: string;
  /** The id of the reason every field is off, drawn once over the form. */
  lockedBy?: string;
}) {
  const t = useTranslations(namespace);
  const group = (kind: Kind, legend: string) => (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-xs font-medium">{legend}</legend>
      <div className="grid grid-cols-2 gap-3 medium:grid-cols-4">
        {fieldsOf(kind).map((field) => (
          <LimitInput key={field} form={form} field={field} label={t(field.split(".")[1] as Period)} lockedBy={lockedBy} />
        ))}
      </div>
    </fieldset>
  );
  return (
    <ConfigSection id={headingId} title={t("title")} description={t("description")}>
      {group("bookingLimits", t("bookings"))}
      {group("durationLimits", t("minutes"))}
    </ConfigSection>
  );
}
