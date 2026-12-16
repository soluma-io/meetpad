import type { Env } from "@/lib/env";

type UidEnv = Pick<Env, "APP_URL"> & Partial<Pick<Env, "ICAL_UID_DOMAIN">>;

/**
 * The domain of the iCalendar UIDs MeetPad writes (`{booking.icalUid}@{domain}`) and recognises
 * in the calendars it reads (ADR-0023). A UID is an identifier, not a link: it is the server's,
 * the same for every organization and when an organization's hosts change, so a calendar never
 * gets a second copy of an event. `ICAL_UID_DOMAIN`, else APP_URL's host.
 */
export function icalUidDomain(env: UidEnv): string {
  return env.ICAL_UID_DOMAIN ?? new URL(env.APP_URL).hostname;
}

/**
 * The same, read from the process environment like MULTI_TENANT, so the ICS builders, which get
 * only the organization's origin for their links, need no environment passed (lib/env.ts
 * validates both variables at startup). `linkBase` stands in for APP_URL where the environment
 * has none (tests).
 */
export function serverIcalUidDomain(linkBase: string): string {
  const configured = process.env.ICAL_UID_DOMAIN?.trim().toLowerCase();
  return icalUidDomain({ APP_URL: process.env.APP_URL?.trim() || linkBase, ...(configured && { ICAL_UID_DOMAIN: configured }) });
}
