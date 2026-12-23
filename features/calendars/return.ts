import { welcomeHref } from "@/features/hosted/onboarding";
import { CALENDARS_PATH } from "./components/display";

/** Where connecting a calendar ends: Calendars, or the welcome steps it was started from. */
export const calendarsReturn = (from: "welcome" | undefined, query: string): string => (from === "welcome" ? `${welcomeHref("calendar")}&${query}` : `${CALENDARS_PATH}?${query}`);
