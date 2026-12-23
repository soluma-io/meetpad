import "server-only";
import { cache } from "react";
import { getDb } from "@/db/client";
import { countInvalidCredentials } from "./connections";

/** How many of a person's calendar connections must be connected again. Read once per request: the sidebar and Availability's tab row both show it. */
export const calendarsToReconnect = cache((userId: string): Promise<number> => countInvalidCredentials(getDb(), userId));
