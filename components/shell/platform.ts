"use client";

import { useSyncExternalStore } from "react";

const noop = () => () => {};

/** Whether the keyboard has a ⌘ key. Only in the browser (an event handler, an effect). */
export const isApple = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** The same while drawing: false on the server and until the page has hydrated. */
export const useApple = () => useSyncExternalStore(noop, isApple, () => false);
