import type { Metadata } from "next";
import type { Database } from "@/db/client";
import { getEnv } from "@/lib/env";
import { bookingPaused } from "./account";

/**
 * What a paused organization says (ADR-0024). Visitors never read why: not about money, a trial or
 * a plan. Its own people read what opens it again.
 */
export const VISITOR_PAUSED = "This page isn't taking bookings right now. Please contact the organizer directly.";
export const HOST_PAUSED = "New bookings are paused until billing is added.";

/** For visitors: the operator's own words (SELF_SERVE_PAUSED_TEXT, plain text), else the built-in text, which the page translates. */
export const visitorPausedText = (): string => getEnv().selfServe?.pausedText ?? VISITOR_PAUSED;

/** A public booking page's metadata while it is paused: out of search engines, which would keep the notice as the page. */
export const pausedMetadata = async (db: Database): Promise<Metadata> => ((await bookingPaused(db)) ? { robots: { index: false } } : {});
