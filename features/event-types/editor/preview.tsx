"use client";

import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { BookingDetails } from "@/features/bookings/components/booking-details";
import { BookingForm, type BookingFormConfig } from "@/features/bookings/components/booking-form";
import { BookingWidget } from "@/features/bookings/components/booking-widget";
import { type BookingsT, madeTitle, titleIn } from "@/features/bookings/event-name";
import { cn } from "@/lib/cn";
import { type FormatPrefs, formatDateTimeRange, prefers12Hour } from "@/lib/format";
import { bookerLocaleTag } from "@/lib/i18n/resolve";
import { type EventTypeFormInput, locationKindLabel } from "../schemas";
import { previewStage, type SectionKey } from "./sections";
import { useEditorState } from "./state";

/** The booking page is laid out for this width and scaled down to the column (never squeezed). */
const DESIGN_WIDTH = 680;

const durationsOf = (f: EventTypeFormInput) => [f.durationMinutes, ...f.extraDurations.filter((d) => d !== f.durationMinutes)];

/** What the booker sees of each location before booking (the booking page's own labels). */
function locationsOf(f: EventTypeFormInput, meetingServerName: string | null) {
  return f.locations.map((l) => ({
    kind: l.kind,
    label: l.kind === "in_person" && l.value ? `In person: ${l.value}` : locationKindLabel(l.kind, meetingServerName),
  }));
}

/** The booking form's settings, from the fields as they stand (the booking page's own mapping). */
function formConfigOf(f: EventTypeFormInput, target: { username: string; team?: string }, slug: string, meetingServerName: string | null, sample: BookingFormConfig["prefill"]): BookingFormConfig {
  return {
    username: target.username,
    ...(target.team && { team: target.team }),
    slug,
    locations: locationsOf(f, meetingServerName),
    maxGuests: f.seatsPerSlot ? 0 : f.maxGuests,
    questions: (f.questions ?? []).map((q) => ({ ...q, options: q.options ?? [], condition: q.condition ?? null })),
    recurring: f.recurringFrequency && f.recurringMaxCount ? { frequency: f.recurringFrequency, maxCount: f.recurringMaxCount } : null,
    requiresConfirmation: Boolean(f.requiresConfirmation),
    splitName: Boolean(f.splitName),
    emailVerification: Boolean(f.requiresBookerEmailVerification),
    ...(f.priceAmount && f.priceCurrency && { price: { amount: f.priceAmount, currency: f.priceCurrency, holdMinutes: 15 } }),
    prefill: sample,
    utm: null,
    embed: false,
    captcha: false,
  };
}

/** The viewer's locale, zone and clock, read in the browser (the booking page does the same). */
function useViewerPrefs(): FormatPrefs | null {
  const pageLocale = useLocale();
  const [prefs, setPrefs] = useState<FormatPrefs | null>(null);
  useEffect(() => {
    const lang = navigator.language || "en-US";
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only formatting
    setPrefs({ locale: bookerLocaleTag(pageLocale as never, lang), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", hour12: prefers12Hour(lang) });
  }, [pageLocale]);
  return prefs;
}

/** A sample time for the form and the confirmation: the next weekday at 10:00, the viewer's time. */
function sampleSlot(minutes: number): { start: number; end: number } {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  d.setHours(10, 0, 0, 0);
  return { start: d.getTime(), end: d.getTime() + minutes * 60_000 };
}

/**
 * Scales its child from the booking page's design width down to the space there is. A phone shows it
 * at full size. It is laid out at the design width and drawn smaller with a transform, its box set to
 * the scaled height: CSS `zoom` lays text out at the small size, where each glyph's place is rounded
 * to a whole pixel and times read "9:4 5 AM". Geometric text keeps the scaled words' spaces whole.
 */
function Scaled({ children }: { children: ReactNode }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [page, setPage] = useState<HTMLDivElement | null>(null);
  // Unknown until the column is measured: the page stays invisible rather than jump from 1 to its scale.
  const [scale, setScale] = useState<number | null>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (!box || !page) return;
    const fit = () => {
      setScale(box.clientWidth >= DESIGN_WIDTH || box.clientWidth < 420 ? 1 : box.clientWidth / DESIGN_WIDTH);
      setHeight(page.offsetHeight);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    observer.observe(page);
    return () => observer.disconnect();
  }, [box, page]);
  const scaled = scale !== null && scale < 1;
  return (
    <div ref={setBox} data-preview-scale={scale ?? undefined} className="min-w-0" style={scaled ? { height: height * scale, overflow: "clip" } : undefined}>
      <div
        ref={setPage}
        className="[text-rendering:geometricPrecision]"
        style={scale === null ? { visibility: "hidden" } : scaled ? { width: DESIGN_WIDTH, transform: `scale(${scale})`, transformOrigin: "top left" } : undefined}
      >
        {children}
      </div>
    </div>
  );
}

/** The card the booking page draws its booker in. */
function BookerCard({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("overflow-clip rounded-xl border border-border bg-card", className)}>{children}</div>;
}

function Note({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{children}</p>;
}

/** The booking page: the details as they stand, with real times from the last save. */
function PagePreview() {
  const { form, saved, config } = useEditorState();
  const t = useTranslations("eventTypes.preview");
  if (!config.bookingTarget) return <Note>{t(config.team ? "noPageManaged" : "noPage")}</Note>;
  if (saved.linkOnly) return <Note>{t("linkOnly")}</Note>;
  // No hosts: no times to ask for (the booking page answers "not found"), so say what gives it some.
  if (config.noHosts) return <Note>{t("noHosts")}</Note>;
  const savedDurations = durationsOf(saved);
  return (
    <BookerCard>
      <BookingWidget
        // A new slug, zone lock, durations or default layout make a new booker (its first load uses them).
        key={`${saved.slug}|${saved.lockTimeZone}|${savedDurations.join(",")}|${form.defaultLayout}`}
        preview
        title={form.title || saved.title}
        hostName={config.hostName}
        description={form.description ?? null}
        durations={savedDurations}
        seated={form.seatsPerSlot !== null}
        lockTimeZone={saved.lockTimeZone ?? null}
        initialLayout={form.defaultLayout ?? undefined}
        weekStart={form.weekStart ?? config.weekStart}
        form={formConfigOf(form, config.bookingTarget, saved.slug, config.meetingServerName, { answers: {} })}
      />
    </BookerCard>
  );
}

/** The booking form, filled in as a booker would, for a sample time. */
function FormPreview() {
  const { form, config } = useEditorState();
  const t = useTranslations("eventTypes.preview");
  const prefs = useViewerPrefs();
  if (!prefs) return null;
  const slot = sampleSlot(form.durationMinutes);
  const sample = { name: t("sampleName"), email: t("sampleEmail"), answers: {} };
  const formConfig = formConfigOf(form, config.bookingTarget ?? { username: "" }, form.slug, config.meetingServerName, sample);
  return (
    <BookerCard>
      {/* The booker's own two columns, the form beside the details. */}
      <div className="@container/booker" inert>
        <div className="grid gap-0 @3xl/booker:grid-cols-[280px_minmax(0,1fr)]">
          <BookingDetails
            preview
            title={form.title}
            hostName={config.hostName}
            description={form.description ?? null}
            durations={durationsOf(form)}
            duration={form.durationMinutes}
            seated={form.seatsPerSlot !== null}
            stacked={false}
            form={formConfig}
            prefs={prefs}
            ready
            onDuration={() => {}}
          />
          <div className="@container/panel min-w-0">
            <div className="p-4 @lg/booker:p-6">
              {/* A new key when a question changes: the form keeps its answers in its own state. */}
              <BookingForm
                key={JSON.stringify(formConfig.questions)}
                preview
                config={formConfig}
                slot={slot}
                duration={form.durationMinutes}
                prefs={prefs}
                tokens={() => ({ hold: "", idempotencyKey: "" })}
                onBack={() => {}}
                onTaken={() => {}}
              />
            </div>
          </div>
        </div>
      </div>
    </BookerCard>
  );
}

/**
 * The sample booking's title: an owner's own pattern as typed, else the app's default (the seated one
 * for seats) in the editor's language, as each reader gets it in theirs (EVT-017).
 */
export function sampleTitle(
  form: Pick<EventTypeFormInput, "eventNameTemplate" | "seatsPerSlot">,
  values: { event: string; host: string; attendee: string; location: string | null },
  t: BookingsT,
): string {
  const { title, made } = madeTitle(form.eventNameTemplate || null, values, { seated: Boolean(form.seatsPerSlot) });
  return titleIn({ title, wording: made && { title: made } }, t);
}

/** The page a booker lands on after booking (the confirmation page's card), for a sample booking. */
function ConfirmationPreview() {
  const { form, config } = useEditorState();
  const t = useTranslations("manage");
  const tp = useTranslations("eventTypes.preview");
  const words = useTranslations("bookings");
  const prefs = useViewerPrefs();
  if (!prefs) return null;
  const slot = sampleSlot(form.durationMinutes);
  const pending = Boolean(form.requiresConfirmation);
  const location = locationsOf(form, config.meetingServerName)[0]?.label ?? null;
  const attendee = tp("sampleName");
  const title = sampleTitle(form, { event: form.title, host: config.hostName, attendee, location }, words);
  const cancel = !form.disableCancelling;
  const reschedule = !form.disableRescheduling && !form.recurringFrequency;
  return (
    <div className="flex flex-col gap-3">
      {form.redirectUrl && <Note>{tp("redirects", { url: form.redirectUrl })}</Note>}
      <div inert className={cn("flex w-full flex-col gap-4 rounded-xl border border-border bg-card p-6", form.redirectUrl && "opacity-60")}>
        <Badge variant={pending ? "warning" : "chip"} className="self-start">
          {pending ? t("badge.pending", { host: config.hostName }) : t("badge.confirmed")}
        </Badge>
        <h2 data-type-exception className="text-xl font-semibold">
          {pending ? t("heading.pending") : t("heading.scheduled")}
        </h2>
        <p className="text-muted-foreground">{pending ? t("notes.pending", { host: config.hostName }) : t("notes.invitationOnWay")}</p>
        <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-4 gap-y-2 border-y border-border py-4">
          <dt className="text-muted-foreground">{t("facts.what")}</dt>
          <dd className="font-medium">{title}</dd>
          <dt className="text-muted-foreground">{t("facts.when")}</dt>
          <dd>{`${formatDateTimeRange(slot.start, slot.end, prefs)} (${prefs.timeZone.replaceAll("_", " ")})`}</dd>
          <dt className="text-muted-foreground">{t("facts.host")}</dt>
          <dd>{config.hostName}</dd>
          <dt className="text-muted-foreground">{t("facts.invitees")}</dt>
          <dd>{`${attendee} (${tp("sampleEmail")})`}</dd>
          {location && (
            <>
              <dt className="text-muted-foreground">{t("facts.where")}</dt>
              <dd className="break-all">{location}</dd>
            </>
          )}
        </dl>
        {!pending && (
          <div className="flex flex-col gap-2">
            <p className="font-semibold">{t("calendar.title")}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline">{t("calendar.google")}</Button>
              <Button variant="outline">{t("calendar.outlook")}</Button>
              <Button variant="outline">{t("calendar.apple")}</Button>
            </div>
          </div>
        )}
        {cancel ? (
          <div className="flex flex-wrap items-start gap-2">
            {reschedule && <Button>{t("actions.reschedule")}</Button>}
            <Button variant="outline">{pending ? t("actions.withdraw") : t("actions.cancel")}</Button>
          </div>
        ) : (
          <p className="text-muted-foreground">{t("actions.locked", { host: config.hostName })}</p>
        )}
      </div>
    </div>
  );
}

/**
 * The live preview beside the settings: the booking page for most sections, the booking form
 * filled in for Booking form, the confirmation page for Confirmation and Reschedule & cancel. It
 * follows the fields as they are typed; times come from the last save.
 */
export function EditorPreview({ section }: { section: SectionKey | null }) {
  const { dirty, config } = useEditorState();
  const t = useTranslations("eventTypes.preview");
  const stage = previewStage(section ?? "basics");
  return (
    <section aria-labelledby="editor-preview-title" data-shell="editor-preview" className="flex flex-col gap-2">
      <div className="flex min-h-6 items-baseline gap-2">
        <h2 id="editor-preview-title" className="text-sm font-medium">
          {t(`stage.${stage}`)}
        </h2>
        {stage === "page" && dirty && config.bookingTarget && <span className="text-xs text-muted-foreground">{t("timesFromSave")}</span>}
      </div>
      <Scaled>{stage === "form" ? <FormPreview /> : stage === "confirmation" ? <ConfirmationPreview /> : <PagePreview />}</Scaled>
    </section>
  );
}
