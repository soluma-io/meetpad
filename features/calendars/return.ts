import { welcomeHref } from "@/features/hosted/onboarding";

/** Where connecting a calendar ends: Calendars, or the welcome steps it was started from. */
export const calendarsReturn = (from: "welcome" | undefined, query: string): string => (from === "welcome" ? `${welcomeHref("calendar")}&${query}` : `/calendars?${query}`);
