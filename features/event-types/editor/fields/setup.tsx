"use client";

import { AlertTriangle, ArrowUpRight } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { FormField } from "@/components/form-field";
import { FieldRow } from "@/components/section-layout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { CALENDARS_PATH } from "@/features/calendars/components/display";
import { CopyButton } from "@/features/dashboard/components/copy-button";
import { minutesText } from "@/features/dashboard/overview";
import { dayOrder, weekdayName } from "@/features/schedules/week";
import { useServerText } from "@/lib/i18n/server-text-client";
import { LOCATION_KINDS, LOCATION_NEEDS_VALUE, type LocationKind, locationKindLabel, slugify } from "../../schemas";
import { hostsSection, sectionHref } from "../sections";
import { useEditorState, useLock } from "../state";
import { NumberInput } from "./controls";

/** Which connected account a location kind needs, if any (INT-008/009). */
const LOCATION_REQUIRES: Partial<
  Record<LocationKind, { provider: string; message: "locations.needGoogle" | "locations.needMicrosoft" | "locations.needZoom" }>
> = {
  google_meet: { provider: "google", message: "locations.needGoogle" },
  ms_teams: { provider: "microsoft", message: "locations.needMicrosoft" },
  zoom: { provider: "zoom", message: "locations.needZoom" },
};

const DURATION_CHOICES = [15, 20, 30, 45, 60, 90, 120];

/** Radix SelectItem values must be non-empty; this stands in for "use the default". */
export const NONE = "__none";
export const fromSelect = (value: string) => (value === NONE ? null : value);

/** Basics: title, description, URL, durations, locations and where bookings are written. */
export function BasicsFields() {
  const { form, set, errors, config, slugTouched, setSlugTouched } = useEditorState();
  const lock = useLock();
  const t = useTranslations("eventTypes");
  const locale = useLocale();
  const [multiple, setMultiple] = useState(form.extraDurations.length > 0);
  const url = `${config.profileUrl}/${form.slug || ""}`;
  const toggleExtra = (d: number) =>
    set({ extraDurations: form.extraDurations.includes(d) ? form.extraDurations.filter((x) => x !== d) : [...form.extraDurations, d] });

  return (
    <>
      <FieldRow label={t("basics.title")} htmlFor="title" error={errors.title}>
        <Input
          id="title"
          value={form.title}
          required
          maxLength={100}
          aria-invalid={errors.title ? true : undefined}
          onChange={(e) => set({ title: e.target.value, ...(slugTouched ? {} : { slug: slugify(e.target.value) }) })}
          {...lock("title")}
        />
      </FieldRow>
      <FieldRow label={t("basics.description")} htmlFor="description" error={errors.description} hint={t("basics.descriptionHint")}>
        <Textarea
          id="description"
          className="min-h-28"
          value={form.description ?? ""}
          maxLength={5000}
          onChange={(e) => set({ description: e.target.value || null })}
          {...lock("description", "description-hint")}
        />
      </FieldRow>
      <FieldRow label={t("basics.url")} htmlFor="slug" error={errors.slug}>
        <div className="flex min-w-0 items-center gap-2">
          {/* Off, only the slug itself fades: the address before it is text to read. */}
          <InputGroup className="min-w-0 flex-1 has-disabled:bg-background has-disabled:opacity-100 dark:has-disabled:bg-background">
            <InputGroupAddon className="max-w-[55%] font-normal">
              <span className="truncate" dir="ltr">{`${config.profileUrl.replace(/^https?:\/\//, "")}/`}</span>
            </InputGroupAddon>
            <InputGroupInput
              id="slug"
              value={form.slug}
              required
              aria-invalid={errors.slug ? true : undefined}
              onChange={(e) => {
                setSlugTouched(true);
                set({ slug: e.target.value.toLowerCase() });
              }}
              {...lock("slug")}
            />
          </InputGroup>
          {!config.isNew && (
            <CopyButton value={url} variant="outline" size="icon" aria-label={t("basics.copyUrl")} className="shrink-0" />
          )}
        </div>
      </FieldRow>
      <FieldRow label={t("duration.default")} htmlFor="duration-minutes" error={errors.durationMinutes}>
        <NumberInput id="duration-minutes" min={5} max={720} step={5} value={form.durationMinutes} onChange={(v) => set({ durationMinutes: v })} invalid={Boolean(errors.durationMinutes)} lock={lock("durationMinutes")} />
        <Field orientation="horizontal" className="pt-1">
          <Switch
            id="multipleDurations"
            checked={multiple}
            onCheckedChange={(on) => {
              setMultiple(on);
              if (!on) set({ extraDurations: [] });
            }}
            {...lock("extraDurations")}
          />
          <FieldLabel htmlFor="multipleDurations" className="font-normal">
            {t("duration.multiple")}
          </FieldLabel>
        </Field>
        {multiple && (
          <div role="group" data-pick-list aria-label={t("duration.alsoChoose")} className="flex flex-wrap gap-x-4 gap-y-3 pt-1">
            {DURATION_CHOICES.filter((d) => d !== form.durationMinutes).map((d) => (
              <Field key={d} orientation="horizontal" className="w-auto">
                <Checkbox id={`extra-${d}`} checked={form.extraDurations.includes(d)} onCheckedChange={() => toggleExtra(d)} {...lock("extraDurations")} />
                <FieldLabel htmlFor={`extra-${d}`} className="font-normal">
                  {minutesText(d, locale)}
                </FieldLabel>
              </Field>
            ))}
          </div>
        )}
      </FieldRow>
      <Locations />
      {!config.team && !config.isNew && <DestinationCalendar />}
    </>
  );
}

function Locations() {
  const { form, set, errors, config } = useEditorState();
  const t = useTranslations("eventTypes");
  const st = useServerText();
  const locked = useLock()("locations");
  const [adding, setAdding] = useState<LocationKind | "">("");
  const used = new Set(form.locations.map((l) => l.kind));
  const setValue = (index: number, value: string | null) =>
    set({ locations: form.locations.map((l, i) => (i === index ? { ...l, value } : l)) });
  const choices = LOCATION_KINDS.filter((k) => !used.has(k) && (k !== "meeting_server" || config.meetingServerName));

  return (
    <FieldRow label={t("locations.label")} hint={t("locations.intro")} error={errors.locations}>
      {form.locations.length > 0 && (
        <ul className="flex flex-col gap-2">
          {form.locations.map((loc, i) => {
            const needs = LOCATION_NEEDS_VALUE[loc.kind];
            const requirement = LOCATION_REQUIRES[loc.kind];
            return (
              <li key={loc.kind} className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{st(locationKindLabel(loc.kind, config.meetingServerName))}</span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => set({ locations: form.locations.filter((_, j) => j !== i) })} {...locked}>
                    {t("locations.remove")}
                  </Button>
                </div>
                {needs && (
                  <FormField
                    label={needs === "address" ? t("locations.address") : needs === "phone" ? t("locations.yourPhone") : t("locations.link")}
                    htmlFor={`location-${loc.kind}`}
                    error={errors[`locations.${i}.value`]}
                    hint={needs === "phone" ? t("locations.phoneHint") : undefined}
                  >
                    <Input id={`location-${loc.kind}`} value={loc.value ?? ""} onChange={(e) => setValue(i, e.target.value || null)} {...locked} />
                  </FormField>
                )}
                {loc.kind === "meeting_server" && (
                  <p className="text-xs text-muted-foreground">
                    {config.meetingServerName ? t("locations.meetingServerRoom", { name: config.meetingServerName }) : t("locations.noMeetingServer")}
                  </p>
                )}
                {loc.kind === "jitsi" && <p className="text-xs text-muted-foreground">{t("locations.jitsiRoom")}</p>}
                {loc.kind === "phone_attendee" && <p className="text-xs text-muted-foreground">{t("locations.phoneAttendee")}</p>}
                {requirement && !config.connections.some((c) => c.provider === requirement.provider && !c.invalid) && (
                  <p className="text-xs text-destructive">{t(requirement.message)}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {choices.length > 0 && (
        <div className="flex items-center gap-2">
          {/* "" (Radix's empty value) shows the placeholder again after "Add". */}
          <Select value={adding} onValueChange={(value) => setAdding(value as LocationKind)}>
            <SelectTrigger id="newLocation" aria-label={t("locations.add")} className="min-w-0 flex-1" {...locked}>
              <SelectValue placeholder={t("locations.add")} />
            </SelectTrigger>
            <SelectContent>
              {choices.map((k) => (
                <SelectItem key={k} value={k}>
                  {st(locationKindLabel(k, config.meetingServerName))}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="outline"
            disabled={!adding}
            onClick={() => {
              if (!adding) return;
              set({ locations: [...form.locations, { kind: adding, value: null }] });
              setAdding("");
            }}
            {...locked}
          >
            {t("locations.addButton")}
          </Button>
        </div>
      )}
    </FieldRow>
  );
}

/** Which calendar new bookings are written to (Basics: where a booking goes). */
function DestinationCalendar() {
  const { config, calendarSettings, setCalendarSettings, errors } = useEditorState();
  const t = useTranslations("eventTypes");
  const writable = config.calendars.filter((cal) => !cal.readOnly);
  return (
    <FieldRow label={t("calendars.destination")} htmlFor="destinationCalendarId" error={errors.destinationCalendarId}>
      {config.calendars.length === 0 ? (
        <NoCalendars />
      ) : (
        <Select
          value={calendarSettings.destinationCalendarId ?? NONE}
          onValueChange={(value) => setCalendarSettings((c) => ({ ...c, destinationCalendarId: fromSelect(value) }))}
        >
          <SelectTrigger id="destinationCalendarId" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t("calendars.destinationDefault")}</SelectItem>
            {writable.map((cal) => (
              <SelectItem key={cal.id} value={cal.id}>
                {cal.name} ({cal.account})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </FieldRow>
  );
}

function NoCalendars() {
  const t = useTranslations("eventTypes");
  return (
    <p className="pt-1.5 text-sm text-muted-foreground">
      {t.rich("calendars.none", {
        link: (chunks) => (
          <Link href={CALENDARS_PATH} className="text-foreground underline underline-offset-4">
            {chunks}
          </Link>
        ),
      })}
    </p>
  );
}

/**
 * Availability: the schedule bookings follow, with its week and time zone and a way to edit it, the
 * calendars checked for conflicts, and any connection that must be made again. A team's event type
 * follows each host's own availability.
 */
export function AvailabilityFields({ base }: { base: string | null }) {
  const { form, set, errors, config, calendarSettings, setCalendarSettings } = useEditorState();
  const t = useTranslations("eventTypes");
  const locale = useLocale();
  const hostsLink = (key: "availability.managed" | "availability.team") =>
    t.rich(key, {
      link: (chunks) =>
        base ? (
          <Link href={sectionHref(base, hostsSection(Boolean(config.managed)))} className="text-foreground underline underline-offset-4">
            {chunks}
          </Link>
        ) : (
          chunks
        ),
    });
  // A managed template takes no team schedule: each member's copy keeps their own hours (the server refuses one).
  if (config.team && config.managed) return <p className="py-3 text-sm text-muted-foreground">{hostsLink("availability.managed")}</p>;
  const team = config.team;
  // A team type has no default: without a team schedule each host keeps their own hours.
  const fallback = team ? undefined : (config.schedules.find((s) => s.isDefault) ?? config.schedules[0]);
  const chosen = config.schedules.find((s) => s.id === form.scheduleId) ?? fallback;
  const broken = team ? [] : config.connections.filter((c) => c.invalid);
  const noTeamSchedules = team && config.schedules.length === 0 && !form.scheduleId;

  return (
    <>
      {team && <p className="pt-3 text-sm text-muted-foreground">{hostsLink("availability.team")}</p>}
      {broken.length > 0 && (
        <Alert variant="destructive" className="my-3">
          <AlertTriangle aria-hidden />
          <AlertTitle>{t("availability.brokenTitle")}</AlertTitle>
          <AlertDescription>
            <p>{t("availability.brokenBody", { accounts: broken.map((c) => c.label).join(", ") })}</p>
            <Link href={CALENDARS_PATH} className="font-medium text-foreground underline underline-offset-4">
              {t("availability.reconnect")}
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {noTeamSchedules ? (
        <p data-testid="no-team-schedules" className="py-3 text-sm text-muted-foreground">
          {t.rich("availability.noTeamSchedules", {
            link: (chunks) =>
              config.teamSchedulesHref ? (
                <Link href={config.teamSchedulesHref} className="text-foreground underline underline-offset-4">
                  {chunks}
                </Link>
              ) : (
                chunks
              ),
          })}
        </p>
      ) : (
        <FieldRow label={t("limits.schedule")} htmlFor="scheduleId" hint={team ? t("availability.teamScheduleHint") : undefined} error={errors.scheduleId}>
          <Select value={form.scheduleId ?? NONE} onValueChange={(value) => set({ scheduleId: fromSelect(value) })}>
            <SelectTrigger id="scheduleId" className="w-full" aria-invalid={errors.scheduleId ? true : undefined}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{team ? t("availability.hostsOwnHours") : t("limits.scheduleDefaultOption")}</SelectItem>
              {config.schedules.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.isDefault ? t("limits.scheduleDefaultMark", { name: s.name }) : s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {chosen && (
            <div data-testid="schedule-week" className="flex flex-col gap-2 rounded-lg border border-border p-3">
              <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1 text-sm">
                {dayOrder(config.weekStart).map((weekday) => {
                  const ranges = chosen.rules.filter((r) => r.weekday === weekday);
                  return (
                    <div key={weekday} className="contents">
                      <dt className={ranges.length ? "font-medium" : "text-muted-foreground"}>{weekdayName(weekday, locale)}</dt>
                      <dd className={ranges.length ? "tabular-nums" : "text-muted-foreground"}>
                        {ranges.length ? ranges.map((r) => `${r.start} – ${r.end}`).join(", ") : t("availability.unavailable")}
                      </dd>
                    </div>
                  );
                })}
              </dl>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-sm">
                <span className="text-muted-foreground">{chosen.timeZone.replaceAll("_", " ")}</span>
                <Link href={chosen.href ?? `/availability/${chosen.id}`} className="inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline">
                  {t("availability.editSchedule")}
                  <ArrowUpRight className="size-3.5" aria-hidden />
                </Link>
              </div>
            </div>
          )}
        </FieldRow>
      )}
      {!team && (
        <FieldRow label={t("calendars.conflicts")} hint={config.calendars.length ? t("calendars.conflictsHint") : undefined}>
          {config.calendars.length === 0 ? (
            <NoCalendars />
          ) : (
            <div role="group" aria-label={t("calendars.conflicts")} className="flex flex-col gap-2 pt-1">
              {config.calendars.map((cal) => (
                <Field key={cal.id} orientation="horizontal">
                  <Checkbox
                    id={`conflict-${cal.id}`}
                    checked={calendarSettings.conflictCalendarIds.includes(cal.id)}
                    onCheckedChange={(v) =>
                      setCalendarSettings((c) => ({
                        ...c,
                        conflictCalendarIds: v === true ? [...c.conflictCalendarIds, cal.id] : c.conflictCalendarIds.filter((x) => x !== cal.id),
                      }))
                    }
                  />
                  <FieldLabel htmlFor={`conflict-${cal.id}`} className="font-normal">
                    {cal.name} <span className="text-muted-foreground">({cal.account})</span>
                  </FieldLabel>
                </Field>
              ))}
            </div>
          )}
        </FieldRow>
      )}
    </>
  );
}
