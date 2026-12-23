"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { createAutosave, type RefusedValue, type SaveOutcome } from "./autosave";

/**
 * Save-on-change for a configuration page (see createAutosave). `saved` is read once: the page
 * keeps its own values afterwards, so a refresh from the server never undoes what is being typed.
 * While a value is unsaved, leaving the page asks first.
 */
export function useAutosave<V extends Record<string, unknown>>(
  saved: V,
  save: (values: V, field: keyof V & string) => Promise<SaveOutcome>,
  { refused }: { refused?: RefusedValue } = {},
) {
  const [engine] = useState(() => createAutosave<V>({ saved, save, refused }));
  useEffect(() => engine.setSave(save), [engine, save]);
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);

  useEffect(() => {
    if (!state.dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [state.dirty]);

  /** The values now, not as last drawn: for a change built on the value before it (a list with one more). */
  const current = () => engine.getState().values;
  return { ...state, current, set: engine.set, flush: engine.flush };
}

/** What the fields need; a form saved from its footer (useSaveForm) offers the same. */
export type Autosave<V extends Record<string, unknown>> = Omit<ReturnType<typeof useAutosave<V>>, "current">;
