import type { ActionState } from "./actions";

/**
 * Saving on change (design-kit rule 13): no Save button; a switch or a select saves at once, a
 * text field half a second after typing stops (or when it loses focus).
 *
 * Each save sends the last saved values with only the changed field on top, so a refused value
 * never blocks the other fields. A refused value stays in its field with its error under it, and
 * the page stays "dirty" until it is fixed (the page warns before leaving), so nothing is lost
 * silently. Saves run one after another.
 */
export type SaveOutcome = { ok: true } | { ok: false; message?: string; fieldErrors?: Partial<Record<string, string>> };
type Values = Record<string, unknown>;

export type AutosaveState<V extends Values> = {
  values: V;
  errors: Partial<Record<keyof V & string, string>> & Partial<Record<string, string>>;
  /** A save is waiting for its debounce or running. */
  saving: boolean;
  /** Some field holds a value that is not saved (pending, or refused). */
  dirty: boolean;
};

export type RefusedValue = "keep" | "putBack";

export const SAVE_DELAY_MS = 500;
const OFFLINE = "Couldn't save. Check your connection and try again.";

export function createAutosave<V extends Values>({
  saved: initial,
  save: initialSave,
  delay = SAVE_DELAY_MS,
  refused = "keep",
  onChange,
}: {
  saved: V;
  /**
   * What a refused value does: "keep" leaves it in its field to be corrected (text); "putBack" shows
   * the stored value again beside the reason (a switch, which has nothing to correct).
   */
  refused?: RefusedValue;
  /** Gets the saved values with the changed field on top, and that field's name (to send it alone). */
  save: (values: V, field: keyof V & string) => Promise<SaveOutcome>;
  delay?: number;
  onChange?: (state: AutosaveState<V>) => void;
}) {
  let save = initialSave;
  const listeners = new Set<() => void>();
  let saved = { ...initial };
  let values = { ...initial };
  let errors: Record<string, string> = {};
  let queued = 0;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let chain: Promise<void> = Promise.resolve();

  const isDirty = () => Object.keys(values).some((k) => !Object.is(values[k], saved[k]));
  const snapshot = (): AutosaveState<V> => ({
    values,
    errors: errors as AutosaveState<V>["errors"],
    saving: queued > 0 || timers.size > 0,
    dirty: isDirty(),
  });
  const emit = () => {
    engine.state = snapshot();
    onChange?.(engine.state);
    for (const listener of listeners) listener();
  };

  const commit = (field: string) => {
    queued += 1;
    chain = chain.then(async () => {
      // The value as it is now: a later keystroke rides along with this save.
      if (Object.is(values[field], saved[field])) {
        // Already saved (it rode along with an earlier save), or put back as it was.
        queued -= 1;
        // A value that was put back keeps its reason on the page until the next save goes through.
        if (refused === "keep") delete errors[field];
        emit();
        return;
      }
      const next = { ...saved, [field]: values[field] } as V;
      let outcome: SaveOutcome;
      try {
        outcome = await save(next, field as keyof V & string);
      } catch {
        outcome = { ok: false, message: OFFLINE };
      }
      queued -= 1;
      if (outcome.ok) {
        saved = next;
        // A refusal stays only on a field that still holds an unsaved value.
        errors = Object.fromEntries(Object.entries(errors).filter(([k]) => k !== field && k in values && !Object.is(values[k], saved[k])));
      } else {
        const named = Object.entries(outcome.fieldErrors ?? {}).filter((e): e is [string, string] => typeof e[1] === "string");
        errors = { ...errors, ...Object.fromEntries(named) };
        if (!named.some(([k]) => k === field)) {
          errors[field] = named.length ? "Not saved: fix the highlighted field first." : (outcome.message ?? OFFLINE);
        }
        if (refused === "putBack") values = { ...values, [field]: saved[field] };
      }
      emit();
    });
    emit();
  };

  const engine = {
    state: snapshot(),
    /** Change one field; `debounce` for typing. */
    set<K extends keyof V & string>(field: K, value: V[K], opts?: { debounce?: boolean }) {
      values = { ...values, [field]: value };
      clearTimeout(timers.get(field));
      timers.delete(field);
      if (opts?.debounce) {
        timers.set(
          field,
          setTimeout(() => {
            timers.delete(field);
            commit(field);
          }, delay),
        );
        emit();
      } else {
        commit(field);
      }
    },
    /** Save a field that is waiting for its debounce now (a text field losing focus). */
    flush(field: keyof V & string) {
      if (!timers.has(field)) return;
      clearTimeout(timers.get(field));
      timers.delete(field);
      commit(field);
    },
    /** Resolves once every save started so far has finished. */
    settled: () => chain,
    /** For useSyncExternalStore. */
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: (): AutosaveState<V> => engine.state,
    /** The page's latest save function (it may close over newer props). */
    setSave(next: typeof initialSave) {
      save = next;
    },
  };
  return engine;
}

/** A form-backed server action's result as a save outcome. */
export function fromActionState(state: ActionState): SaveOutcome {
  return state.status === "error" ? { ok: false, message: state.message, fieldErrors: state.fieldErrors } : { ok: true };
}

/** The values as a form would post them: text as is, a switch as a ticked checkbox ("on", or absent). */
export function toFormData(values: Values): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === "boolean") {
      if (value) data.set(key, "on");
    } else if (value !== null && value !== undefined) {
      data.set(key, String(value));
    }
  }
  return data;
}
