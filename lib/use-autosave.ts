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

  return { ...state, set: engine.set, flush: engine.flush };
}

export type Autosave<V extends Record<string, unknown>> = ReturnType<typeof useAutosave<V>>;
