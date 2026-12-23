"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { createSaveForm, type SaveFormOutcome } from "./save-form";

/**
 * Save-from-the-footer for an item's own page (see createSaveForm). `saved` is read once. While a
 * value is unsaved, leaving the page asks first: its footer holds the page (SaveFooter's `dirty`).
 */
export function useSaveForm<V extends Record<string, unknown>>(saved: V, save: (values: V, changed: (keyof V & string)[]) => Promise<SaveFormOutcome>) {
  const [engine] = useState(() => createSaveForm<V>({ saved, save }));
  useEffect(() => engine.setSave(save), [engine, save]);
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);
  return { ...state, set: engine.set, flush: engine.flush, submit: engine.submit, reset: engine.reset };
}

export type SaveForm<V extends Record<string, unknown>> = ReturnType<typeof useSaveForm<V>>;
