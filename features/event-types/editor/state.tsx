"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useActionState,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LockedReason } from "@/components/locked-reason";
import { SaveFooter } from "@/components/shell/save-footer";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { type ActionState, idle } from "@/lib/actions";
import { cn } from "@/lib/cn";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import type { EventTypeFormInput } from "../schemas";
import { type Locks, type LockProps, lockPropsFor, lockReasonId, locksSection, withoutLocked } from "./managed";
import { useEditorNav } from "./nav-state";
import { SECTION_KEYS, type SectionKey, sameEditor, sectionHref, sectionOfField } from "./sections";
import { ExtraDirtyContext } from "./extra-dirty";

export type CalendarOption = { id: string; name: string; account: string; readOnly: boolean };
export type CalendarSettings = { conflictCalendarIds: string[]; destinationCalendarId: string | null };
export type ScheduleOption = {
  id: string;
  name: string;
  isDefault: boolean;
  timeZone: string;
  rules: { weekday: number; start: string; end: string }[];
  /** Where it is edited, when not the person's own Availability (a team's schedule). */
  href?: string;
};
/** A connected calendar or meeting account; `invalid` when it must be connected again. */
export type ConnectionOption = { id: string; provider: string; providerName: string; label: string; invalid: boolean };

/** What the editor knows besides the event type's own fields: the same on every section. */
export type EditorConfig = {
  team: boolean;
  /** A managed template: its members are chosen under Assignment, not Hosts. */
  managed?: boolean;
  isNew: boolean;
  /** The booking page's address without the slug: `https://…/ada` or `https://…/team/support`. */
  profileUrl: string;
  /** The host's name as the booking page shows it (a team: its name). */
  hostName: string;
  schedules: ScheduleOption[];
  calendars: CalendarOption[];
  connections: ConnectionOption[];
  /** The own meeting server's name (MEETING_SERVER_NAME), or null when none is configured (INT-016). */
  meetingServerName: string | null;
  /** A payment account is connected, so Payments can ask for a price (PAY-001). */
  paymentsAvailable: boolean;
  /** The host's first day of the week (0 = Sunday). */
  weekStart: number;
  /**
   * Whose booking page the preview asks for times: a person's username or a team's slug. Null when
   * there is no booking page to ask (no username yet, a managed template, a new event type).
   */
  bookingTarget: { username: string; team?: string } | null;
  /** A team event type with no hosts, as last saved: its booking page has no times to show. */
  noHosts?: boolean;
  /** The instance asks bookers for a proof of work (ADM-007); the preview never sends one. */
  captcha: boolean;
  /** A team event type: the team's Availability tab, where its schedules are made. */
  teamSchedulesHref?: string;
  /** A member's copy of a team's managed event type: the settings the template locks. Never set on the template. */
  locks?: Locks;
};

const NOTICE_UNITS = { minutes: 1, hours: 60, days: 1440 } as const;
export type NoticeUnit = keyof typeof NOTICE_UNITS;
export type Notice = { value: number; unit: NoticeUnit };

function splitNotice(minutes: number): Notice {
  if (minutes && minutes % 1440 === 0) return { value: minutes / 1440, unit: "days" };
  if (minutes && minutes % 60 === 0) return { value: minutes / 60, unit: "hours" };
  return { value: minutes, unit: "minutes" };
}

/** The form's id: the footer's Save submits it from outside. */
export const FORM_ID = "event-type-form";

type EditorState = {
  config: EditorConfig;
  form: EventTypeFormInput;
  set: (patch: Partial<EventTypeFormInput>) => void;
  /** Whether the URL follows the title (a new event type until its URL is edited). */
  slugTouched: boolean;
  setSlugTouched: (touched: boolean) => void;
  notice: Notice;
  setNotice: (notice: Notice) => void;
  calendarSettings: CalendarSettings;
  setCalendarSettings: Dispatch<SetStateAction<CalendarSettings>>;
  /** The JSON Save sends. */
  payload: string;
  /** Errors by field path, in the page's language. */
  errors: Partial<Record<string, string>>;
  result: ActionState;
  action: (formData: FormData) => void;
  pending: boolean;
  dirty: boolean;
  /** A form the Save sends along (hosts, assignments) holds unsaved changes. */
  extraDirty: boolean;
  /** The fields as last saved (or loaded): what the booking page serves until Save. */
  saved: EventTypeFormInput;
  /** Marks the moment of a submit, so the fields sent become the saved ones once it succeeds. */
  markSubmitted: () => void;
};

const EditorStateContext = createContext<EditorState | null>(null);

export function useEditorState(): EditorState {
  const ctx = useContext(EditorStateContext);
  if (!ctx) throw new Error("useEditorState must be used inside <EditorStateProvider>");
  return ctx;
}

/** For each setting's control: what turns it off when the team's template locks it, spread last on the control. */
export function useLock(): (key: keyof EventTypeFormInput, hintId?: string) => LockProps {
  const { locks } = useEditorState().config;
  return (key, hintId) => lockPropsFor(locks, key, hintId);
}

/** The event type being edited, as one state for the top bar (Hidden), the settings column and the preview. */
export function EditorStateProvider({ initial, calendarSettings: initialCalendars, config, action, children }: {
  initial: EventTypeFormInput;
  calendarSettings: CalendarSettings;
  config: EditorConfig;
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  children: ReactNode;
}) {
  const [form, setForm] = useState<EventTypeFormInput>(initial);
  const [slugTouched, setSlugTouched] = useState(!config.isNew);
  const [notice, setNotice] = useState(splitNotice(initial.minNoticeMinutes));
  const [calendarSettings, setCalendarSettings] = useState<CalendarSettings>(initialCalendars);
  const [result, dispatch, pending] = useActionState(action, idle);
  const st = useServerText();

  const payload = JSON.stringify({ ...form, minNoticeMinutes: notice.value * NOTICE_UNITS[notice.unit], calendarSettings });
  // "Unsaved changes" means the fields differ from what was last saved (or loaded).
  const [baseline, setBaseline] = useState(payload);
  const [submitted, setSubmitted] = useState(payload);
  const [seen, setSeen] = useState(result);
  if (seen !== result) {
    setSeen(result);
    if (result.status === "success") setBaseline(submitted);
  }

  const errors = useMemo(
    () => Object.fromEntries(Object.entries(result.fieldErrors ?? {}).map(([field, message]) => [field, st(message)])),
    [result, st],
  );

  // The forms beside this one that the Save sends along, while they hold changes.
  const [extras, setExtras] = useState<ReadonlySet<string>>(() => new Set());
  const reportExtra = useCallback((key: string, isDirty: boolean) => {
    setExtras((prev) => {
      if (prev.has(key) === isDirty) return prev;
      const next = new Set(prev);
      if (isDirty) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const value = useMemo<EditorState>(
    () => ({
      config,
      form,
      set: (patch) => setForm((f) => ({ ...f, ...withoutLocked(patch, config.locks) })),
      slugTouched,
      setSlugTouched,
      notice,
      setNotice,
      calendarSettings,
      setCalendarSettings,
      payload,
      errors,
      result,
      action: dispatch,
      pending,
      dirty: payload !== baseline,
      extraDirty: extras.size > 0,
      saved: JSON.parse(baseline) as EventTypeFormInput,
      markSubmitted: () => setSubmitted(payload),
    }),
    [config, form, slugTouched, notice, calendarSettings, payload, errors, result, dispatch, pending, baseline, extras],
  );
  return (
    <EditorStateContext.Provider value={value}>
      <ExtraDirtyContext.Provider value={reportExtra}>{children}</ExtraDirtyContext.Provider>
    </EditorStateContext.Provider>
  );
}

/** The sections holding an error after a save, in nav order. */
export function invalidSections(errors: Partial<Record<string, string>>): SectionKey[] {
  const hit = new Set(Object.keys(errors).map(sectionOfField).filter((s): s is SectionKey => s !== null));
  return SECTION_KEYS.filter((key) => hit.has(key));
}

/**
 * The form around every section (each stays mounted, so Save sends every field; the others are
 * `hidden`). After a save that failed, the sidebar marks the sections holding an error and, when
 * the shown one holds none, the first that does opens. A field the browser finds invalid in a
 * hidden section opens that section too.
 */
export function EditorForm({ base, section, children }: { base: string | null; section: SectionKey | null; children: ReactNode }) {
  const { action, result, errors, payload, markSubmitted } = useEditorState();
  const { setInvalid } = useEditorNav();
  const st = useServerText();
  const router = useRouter();
  const handled = useRef(result);

  useEffect(() => {
    const invalid = invalidSections(errors);
    setInvalid(invalid);
    if (handled.current === result) return;
    handled.current = result;
    if (base && section && invalid.length > 0 && !invalid.includes(section)) {
      router.replace(sectionHref(base, invalid[0]!), { scroll: false });
    }
  }, [errors, result, setInvalid, base, section, router]);
  // Leaving the editor clears its marks from the sidebar.
  useEffect(() => () => setInvalid([]), [setInvalid]);

  const dispatch = submitWithoutReset(action);
  return (
    <form
      id={FORM_ID}
      action={action}
      onSubmit={(event) => {
        markSubmitted();
        dispatch(event);
        // A team's hosts or a managed type's assignments are their own forms (a form can't hold
        // another): Save sends them as well while they have changes.
        for (const extra of document.querySelectorAll<HTMLFormElement>("form[data-editor-extra][data-dirty]")) extra.requestSubmit();
      }}
      onInvalidCapture={(event) => {
        const hidden = (event.target as HTMLElement).closest<HTMLElement>("[data-section][hidden]");
        const key = hidden?.dataset.section;
        if (key && base) router.replace(sectionHref(base, key as SectionKey), { scroll: false });
      }}
      className="flex flex-col"
    >
      <input type="hidden" name="payload" value={payload} />
      {result.message && (
        <Alert variant={result.status === "success" ? "success" : "destructive"} className="mb-4">
          <AlertDescription>{st(result.message)}</AlertDescription>
        </Alert>
      )}
      {children}
    </form>
  );
}

/** One section of the form: its title, why some of it is off, and its fields; hidden unless it is the one shown. */
export function Section({ id, current, title, intro, children }: {
  id: SectionKey;
  current: SectionKey | null;
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}) {
  const { locks } = useEditorState().config;
  const t = useTranslations("eventTypes.editor");
  return (
    <section
      id={id}
      data-section={id}
      aria-labelledby={`${id}-title`}
      hidden={current !== null && current !== id}
      className={cn("flex flex-col", current === null && "pb-8")}
    >
      <h2 id={`${id}-title`} className="text-base font-semibold">
        {title}
      </h2>
      {intro && <p className="pt-1 text-sm text-muted-foreground">{intro}</p>}
      {locks && locksSection(locks, id) && (
        <LockedReason id={lockReasonId(id)} className="pt-2">
          {t("lockedByTeam", { team: locks.team })}
        </LockedReason>
      )}
      <div className="flex flex-col pt-2">{children}</div>
    </section>
  );
}

/**
 * The editor's foot (Save is never in the top bar): pinned to the bottom of the settings column,
 * "Unsaved changes" on the left while there are any, then Save with its ⌘↵. Save is always there and
 * always pressable, on every section; Cancel, beside it, goes back to the list the event type is in.
 * While there are changes, leaving the editor asks first; moving between its sections keeps them.
 */
export function EditorFooter({ cancelHref }: { cancelHref: string }) {
  const { dirty, extraDirty, pending } = useEditorState();
  const t = useTranslations("eventTypes.editor");
  return (
    <SaveFooter
      form={FORM_ID}
      label={t("save")}
      dirty={dirty || extraDirty}
      keeps={sameEditor}
      saving={pending}
      note={dirty || extraDirty ? t("unsaved") : null}
      cancel={{ href: cancelHref, label: t("cancel") }}
    />
  );
}
