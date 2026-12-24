"use client";

import { CalendarPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CONFIG_FIELD_CLASS, ConfigField } from "@/components/config-fields";
import { LockedReason } from "@/components/locked-reason";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Combobox, timeZoneOptions } from "@/components/ui/combobox";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { TimePicker } from "@/components/ui/time-picker";
import { formatDate, localDateOf, parseDate, wallToUtc } from "@/lib/availability/tz";
import { cn } from "@/lib/cn";
import { type FormatPrefs, formatDuration } from "@/lib/format";
import { useServerText } from "@/lib/i18n/server-text-client";
import type { Answer } from "../responses";
import type { BookableType } from "../server/bookable";
import { hostCreateBookingAction, hostSlotsAction } from "../server/host-booking-actions";
import { type Month, monthOf, monthRange, rangeWindow, type Slot, shiftMonth } from "./booker-view";
import { MonthCalendar } from "./month-calendar";
import { QuestionField } from "./question-field";

const FORM_ID = "host-booking-form";
const SELECT_CLASS = cn(CONFIG_FIELD_CLASS, "data-[size=default]:h-8 max-medium:data-[size=default]:h-10");
const MAX_GUESTS = 10;
/** Enough to catch a slip before sending; the server checks the address properly. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The guests typed in one box: split on commas, semicolons and line breaks, each kept once. */
export function guestList(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((g) => g.trim().toLowerCase()).filter(Boolean))];
}

type Errors = Partial<Record<string, string>>;

/**
 * Bookings' "+ Booking" (BKG-017): the person books a meeting for someone, on an event type the server lets
 * them book (`bookableEventTypes`). Times come from the same slots as the API's; "Any time" (where the server
 * allows it) is a day and a time instead, and the server still refuses a clash with another booking or a busy
 * calendar. The attendee gets the confirmation and a link to manage it. One key per open sheet, so sending it
 * twice makes one booking. Done, the new booking opens in its place.
 */
export function HostBookingSheet({ types, closeHref, prefs, zone, weekStart, today, now, paused }: {
  types: BookableType[];
  closeHref: string;
  /** The person's own: times are shown in their zone. */
  prefs: FormatPrefs;
  /** Their time zone, as the page names it. */
  zone: string;
  weekStart: number;
  /** `yyyy-MM-dd` in their zone. */
  today: string;
  /** The page's time, epoch ms. */
  now: number;
  /** The organization takes no new bookings: the reason Book is off. */
  paused: string | null;
}) {
  const t = useTranslations("bookings.new");
  const st = useServerText();
  const router = useRouter();
  const [typeId, setTypeId] = useState(types[0]?.id ?? "");
  const type = types.find((x) => x.id === typeId);
  const [duration, setDuration] = useState(type?.durations[0] ?? 0);
  const [anyTime, setAnyTime] = useState(false);
  const todayDate = useMemo(() => parseDate(today), [today]);
  const [month, setMonth] = useState<Month>(() => monthOf(todayDate));
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [anyDay, setAnyDay] = useState(today);
  const [anyClock, setAnyClock] = useState("09:00");
  const [person, setPerson] = useState({ name: "", firstName: "", lastName: "", email: "", timeZone: prefs.timeZone });
  const [locationIndex, setLocationIndex] = useState(0);
  const [phone, setPhone] = useState("");
  const [answers, setAnswers] = useState<Record<string, Answer | undefined>>({});
  const [guests, setGuests] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [refused, setRefused] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const key = useRef("");
  const seq = useRef(0);
  const timeZones = useMemo(() => timeZoneOptions(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [prefs.timeZone], person.timeZone), [person.timeZone, prefs.timeZone]);

  const requestKey = `${typeId}|${duration}|${month.year}-${month.month}`;
  const load = useCallback(async () => {
    if (!typeId || anyTime) return;
    const n = ++seq.current;
    const span = rangeWindow(monthRange(month), prefs.timeZone, Date.now());
    if (!span) {
      setSlots([]);
      setLoadedKey(requestKey);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const answer = await hostSlotsAction({ eventTypeId: typeId, durationMin: duration, start: span.start, end: span.end });
      if (n !== seq.current) return;
      if (answer.ok) setSlots(answer.slots);
      else {
        setSlots([]);
        setLoadError(st(answer.message));
      }
      setLoadedKey(requestKey);
    } catch {
      if (n === seq.current) setLoadError(t("loadError"));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [typeId, anyTime, month, prefs.timeZone, duration, requestKey, st, t]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetching is the effect's purpose
    void load();
  }, [load]);

  const byDate = useMemo(() => {
    const map = new Map<string, Slot[]>();
    for (const s of slots) {
      const day = formatDate(localDateOf(s.start, prefs.timeZone));
      map.set(day, [...(map.get(day) ?? []), s]);
    }
    return map;
  }, [slots, prefs.timeZone]);

  const pickType = (id: string) => {
    const next = types.find((x) => x.id === id);
    setTypeId(id);
    setDuration(next?.durations[0] ?? 0);
    setAnyTime(false);
    setChosen(null);
    setSelectedDate(null);
    setLocationIndex(0);
    setAnswers({});
    setErrors({});
    setRefused(null);
  };
  const onSelectDate = useCallback((day: string) => setSelectedDate(day), []);

  const start = anyTime ? (anyDay && anyClock ? wallToUtc(parseDate(anyDay), toMinutes(anyClock), prefs.timeZone) : null) : chosen;
  const guestEmails = guestList(guests);
  const name = type?.splitName ? `${person.firstName} ${person.lastName}`.trim() : person.name.trim();
  const location = type?.locations[locationIndex];

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!type || sending || paused) return;
    const missing: Errors = {};
    if (start === null) missing.start = t("pickTime");
    if (type.splitName ? !person.firstName.trim() || !person.lastName.trim() : !person.name.trim()) missing[type.splitName ? "attendee" : "attendee.name"] = t("nameRequired");
    if (!EMAIL.test(person.email.trim())) missing["attendee.email"] = t("emailRequired");
    if (type.maxGuests > 0 && guestEmails.length > Math.min(MAX_GUESTS, type.maxGuests)) missing.guests = t("tooManyGuests", { max: Math.min(MAX_GUESTS, type.maxGuests) });
    if (Object.keys(missing).length) {
      setErrors(missing);
      return;
    }
    key.current ||= crypto.randomUUID();
    setSending(true);
    setRefused(null);
    try {
      const result = await hostCreateBookingAction({
        eventTypeId: type.id,
        start,
        durationMin: duration,
        attendee: {
          name,
          email: person.email.trim(),
          timeZone: person.timeZone,
          locale: prefs.locale,
          ...(type.splitName && { firstName: person.firstName || undefined, lastName: person.lastName || undefined }),
        },
        guests: type.maxGuests > 0 ? guestEmails : [],
        notes: notes.trim() || undefined,
        ...(type.locations.length > 0 && { locationIndex }),
        ...(location?.kind === "phone_attendee" && { phone }),
        responses: Object.fromEntries(Object.entries(answers).filter((entry): entry is [string, Answer] => entry[1] !== undefined)),
        anyTime,
        idempotencyKey: key.current,
      });
      if (result.status === "success" && result.href) {
        router.replace(result.href, { scroll: false });
        router.refresh();
        return;
      }
      setErrors(result.fieldErrors ?? {});
      setRefused(result.message ? st(result.message) : t("failed"));
      // A refused time is gone: show the month as it is now.
      if (!anyTime) void load();
    } catch {
      setRefused(t("failed"));
    } finally {
      setSending(false);
    }
  };

  const error = (k: string) => (errors[k] ? st(errors[k]) : undefined);
  const field = (id: string, label: string, value: string, onChange: (v: string) => void, extra: { type?: string; errorKey: string; hint?: string; autoComplete?: string; required?: boolean }) => (
    <ConfigField name={id} label={label} hint={extra.hint} error={error(extra.errorKey)}>
      <Input
        id={id}
        type={extra.type ?? "text"}
        value={value}
        required={extra.required}
        autoComplete={extra.autoComplete}
        onChange={(e) => onChange(e.target.value)}
        className={CONFIG_FIELD_CLASS}
        aria-invalid={errors[extra.errorKey] ? true : undefined}
        aria-describedby={errors[extra.errorKey] ? `${id}-error` : extra.hint ? `${id}-hint` : undefined}
      />
    </ConfigField>
  );

  const busy = !anyTime && (loading || loadedKey !== requestKey);
  return (
    <ShellSheet
      icon={CalendarPlus}
      title={t("title")}
      closeHref={closeHref}
      footer={type ? { action: <SheetAction form={FORM_ID} disabled={sending} lockedBy={paused ? "host-booking-paused" : undefined}>{t("book")}</SheetAction> } : undefined}
    >
      {!type ? (
        <p className="text-sm text-muted-foreground" data-testid="host-booking-none">
          {t.rich("none", {
            link: (chunks) => (
              <Link href="/event-types" className="text-foreground underline underline-offset-4">
                {chunks}
              </Link>
            ),
          })}
        </p>
      ) : (
        <form id={FORM_ID} onSubmit={onSubmit} noValidate className="flex flex-col gap-4" data-testid="host-booking-form">
          {paused && <LockedReason id="host-booking-paused">{st(paused)}</LockedReason>}
          <ConfigField name="host-booking-type" label={t("eventType")}>
            <Select value={typeId} onValueChange={pickType}>
              <SelectTrigger id="host-booking-type" className={SELECT_CLASS}>
                <SelectValue>{type.team ? t("ofTeam", { title: type.title, team: type.team }) : type.title}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {types.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.team ? t("ofTeam", { title: x.title, team: x.team }) : x.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ConfigField>
          {type.durations.length > 1 && (
            <ConfigField name="host-booking-duration" label={t("duration")}>
              <Select
                value={String(duration)}
                onValueChange={(v) => {
                  setDuration(Number(v));
                  setChosen(null);
                }}
              >
                <SelectTrigger id="host-booking-duration" className={SELECT_CLASS}>
                  <SelectValue>{formatDuration(duration, prefs.locale)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {type.durations.map((d) => (
                    <SelectItem key={d} value={String(d)}>
                      {formatDuration(d, prefs.locale)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </ConfigField>
          )}
          {type.anyTime && (
            <div className="flex items-start gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <label htmlFor="host-booking-any-time" className="text-sm font-medium">
                  {t("anyTime")}
                </label>
                <span id="host-booking-any-time-hint" className="text-xs text-muted-foreground">
                  {t(type.team ? "anyTimeHintTeam" : "anyTimeHint")}
                </span>
              </div>
              <Switch
                id="host-booking-any-time"
                checked={anyTime}
                onCheckedChange={(on) => {
                  setAnyTime(on);
                  setErrors({});
                }}
                aria-describedby="host-booking-any-time-hint"
              />
            </div>
          )}
          <p className="text-xs text-muted-foreground" data-testid="host-booking-zone">
            {t("timesIn", { zone })}
          </p>
          {anyTime ? (
            <div className="grid grid-cols-2 gap-3">
              <ConfigField name="host-booking-day" label={t("day")} error={error("start")}>
                <DatePicker id="host-booking-day" value={anyDay} min={today} onValueChange={setAnyDay} weekStartsOn={weekStart} aria-invalid={errors.start ? true : undefined} />
              </ConfigField>
              <ConfigField name="host-booking-clock" label={t("time")}>
                <TimePicker id="host-booking-clock" value={anyClock} onValueChange={setAnyClock} hour12={prefs.hour12} className={cn(SELECT_CLASS, "w-full")} />
              </ConfigField>
            </div>
          ) : (
            <div className="@container/booker @container/panel flex flex-col gap-1.5">
              <MonthCalendar
                month={month}
                today={todayDate}
                weekStart={weekStart}
                prefs={prefs}
                byDate={byDate}
                selectedDate={selectedDate}
                busy={busy}
                loading={loading}
                loadError={loadError}
                empty={!busy && slots.length === 0}
                seated={false}
                stacked
                nowMs={now}
                chosen={chosen}
                onChangeMonth={(delta) => {
                  setMonth((m) => shiftMonth(m, delta));
                  setSelectedDate(null);
                }}
                onSelectDate={onSelectDate}
                onChooseSlot={(slot) => {
                  setChosen(slot.start);
                  setErrors(({ start: _start, ...rest }) => rest);
                }}
              />
              {errors.start && <p id="host-booking-start-error" className="text-xs text-destructive">{errors.start}</p>}
            </div>
          )}
          {type.splitName ? (
            <div className="grid grid-cols-2 gap-3">
              {field("host-booking-first", t("firstName"), person.firstName, (firstName) => setPerson((p) => ({ ...p, firstName })), { errorKey: "attendee", autoComplete: "off", required: true })}
              {field("host-booking-last", t("lastName"), person.lastName, (lastName) => setPerson((p) => ({ ...p, lastName })), { errorKey: "attendee.lastName", autoComplete: "off", required: true })}
            </div>
          ) : (
            field("host-booking-name", t("name"), person.name, (value) => setPerson((p) => ({ ...p, name: value })), { errorKey: "attendee.name", autoComplete: "off", required: true })
          )}
          {field("host-booking-email", t("email"), person.email, (email) => setPerson((p) => ({ ...p, email })), { type: "email", errorKey: "attendee.email", autoComplete: "off", required: true })}
          <ConfigField name="host-booking-zone" label={t("timeZone")} hint={t("timeZoneHint")}>
            <Combobox
              id="host-booking-zone"
              options={timeZones}
              value={person.timeZone}
              onValueChange={(timeZone) => setPerson((p) => ({ ...p, timeZone }))}
              className={CONFIG_FIELD_CLASS}
              aria-describedby="host-booking-zone-hint"
            />
          </ConfigField>
          {type.locations.length > 1 && (
            <ConfigField name="host-booking-location" label={t("location")}>
              <Select value={String(locationIndex)} onValueChange={(v) => setLocationIndex(Number(v))}>
                <SelectTrigger id="host-booking-location" className={SELECT_CLASS}>
                  <SelectValue>{location ? st(location.label) : undefined}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {type.locations.map((l, i) => (
                    <SelectItem key={`${l.kind}-${i}`} value={String(i)}>
                      {st(l.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </ConfigField>
          )}
          {location?.kind === "phone_attendee" &&
            field("host-booking-phone", t("phone"), phone, setPhone, { type: "tel", errorKey: "phone", hint: t("phoneHint"), autoComplete: "off", required: true })}
          {type.questions.map((q) => (
            <QuestionField
              key={q.key}
              tone="app"
              question={q}
              value={answers[q.key]}
              error={error(`responses.${q.key}`)}
              onChange={(value) => setAnswers((a) => ({ ...a, [q.key]: value }))}
            />
          ))}
          {type.maxGuests > 0 && (
            <ConfigField name="host-booking-guests" label={t("guests")} hint={t("guestsHint", { max: Math.min(MAX_GUESTS, type.maxGuests) })} error={error("guests")}>
              <Textarea
                id="host-booking-guests"
                rows={2}
                value={guests}
                onChange={(e) => setGuests(e.target.value)}
                aria-invalid={errors.guests ? true : undefined}
                aria-describedby={errors.guests ? "host-booking-guests-error" : "host-booking-guests-hint"}
              />
            </ConfigField>
          )}
          <ConfigField name="host-booking-notes" label={t("notes")} hint={t("notesHint")} error={error("notes")}>
            <Textarea id="host-booking-notes" rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} aria-describedby="host-booking-notes-hint" />
          </ConfigField>
          <p className="text-sm text-muted-foreground" data-testid="host-booking-who">
            {t("whoGetsIt", { name: name || t("theAttendee"), guests: type.maxGuests > 0 ? guestEmails.length : 0 })}
          </p>
          {refused && (
            <Alert variant="destructive">
              <AlertDescription>{refused}</AlertDescription>
            </Alert>
          )}
        </form>
      )}
    </ShellSheet>
  );
}

const toMinutes = (clock: string) => {
  const [h, m] = clock.split(":").map(Number);
  return h * 60 + m;
};

