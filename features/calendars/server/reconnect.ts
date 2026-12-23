import "server-only";
import { cache } from "react";
import { getDb } from "@/db/client";
import { countCalendarsNeedingAttention } from "./connections";

/** How many of a person's calendar connections must be connected again or cannot be read. Read once per request: the sidebar and Availability's tab row both show it. */
export const calendarsToReconnect = cache((userId: string): Promise<number> => countCalendarsNeedingAttention(getDb(), userId));
