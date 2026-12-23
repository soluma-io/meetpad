import { createDAVClient, type DAVCalendar } from "tsdav";
import { z } from "zod";
import { buildIcs } from "@/lib/ics";
import { ensureOk, IntegrationError, toIntegrationError } from "./errors";
import { busyFromIcs } from "./ical";
import type { CalendarAdapter, CalendarEventInput, FetchLike, ProviderContext, ProviderDefinition } from "./types";

/**
 * Generic CalDAV (INT-004): iCloud, Fastmail, Nextcloud and any RFC 4791 server.
 * Every request goes through the context's fetch (SSRF-safe for user-supplied servers). Busy
 * times are read with a calendar-query + local recurrence expansion (free-busy-query isn't
 * supported by iCloud). The same adapter serves the sign-in provider's CalDAV server with an
 * OAuth access token (INT-017, `oidc-caldav.ts`): only how the account is reached differs.
 */

export const caldavCredentialSchema = z.object({
  serverUrl: z.string().url(),
  username: z.string().min(1),
  password: z.string().min(1),
});
export type CaldavCredential = z.infer<typeof caldavCredentialSchema>;

export { CALDAV_PRESETS } from "./caldav-presets";

/** How a CalDAV account is reached: its server and the `Authorization` to send. */
export type DavAccess = {
  serverUrl: string;
  auth: { type: "basic"; username: string; password: string } | { type: "bearer"; token: string };
  /**
   * Refuse requests to any other origin than `serverUrl`'s, e.g. calendar URLs or redirects the
   * server names elsewhere: a bearer token is then only ever sent to the configured server.
   */
  sameOriginOnly?: boolean;
};

function pinnedFetch(fetch: FetchLike, serverUrl: string): FetchLike {
  const origin = new URL(serverUrl).origin;
  return (url, init) =>
    new URL(url).origin === origin ? fetch(url, init) : Promise.reject(new IntegrationError("invalid", "CalDAV server named another host"));
}

/** A 401 to the credentials sent, raised by `signInChecked` so tsdav can't try on past it. */
class SignInRefused extends Error {
  constructor() {
    super("401 Unauthorized");
    this.name = "SignInRefused";
  }
}

/**
 * A 401 tsdav answers itself, by one retry with Digest: a Digest challenge without Basic to a request
 * not yet signed with Digest (a server that takes Digest only, such as Baïkal by default), or an
 * expired nonce (`stale=true`) to one that was. A 401 to that retry is a refusal.
 */
function digestAsks(res: Response, init: RequestInit | undefined): boolean {
  const challenge = res.headers.get("www-authenticate") ?? "";
  const scheme = (name: string) => new RegExp(`(^|,)\\s*${name}\\b`, "i").test(challenge);
  if (!scheme("digest")) return false;
  const signedWithDigest = /^digest\b/i.test(new Headers(init?.headers).get("authorization") ?? "");
  return signedWithDigest ? /\bstale\s*=\s*"?true"?/i.test(challenge) : !scheme("basic");
}

/**
 * A 401 from the server is a refused sign-in, and the client's requests end there: every later one
 * fails at once. Servers slow each failed sign-in on purpose, and tsdav's discovery would otherwise
 * try two more addresses, so a changed password took longer to come back than a busy read waits,
 * and the read failed as "can't be read" before it could say "reconnect". A 401 at the well-known
 * address (RFC 6764) only ends the discovery there: the server's own address decides. A Digest
 * challenge goes back to tsdav, which signs the request again (`digestAsks`).
 */
function signInChecked(fetch: FetchLike): FetchLike {
  let refused = false;
  let wellKnownRefused = false;
  return async (url, init) => {
    const wellKnown = new URL(url).pathname.startsWith("/.well-known/");
    if (refused || (wellKnown && wellKnownRefused)) throw new SignInRefused();
    const res = await fetch(url, init);
    if (res.status !== 401 || digestAsks(res, init)) return res;
    await res.body?.cancel().catch(() => undefined);
    if (wellKnown) wellKnownRefused = true;
    else refused = true;
    throw new SignInRefused();
  };
}

async function client(access: DavAccess, fetch: FetchLike) {
  try {
    return await createDAVClient({
      serverUrl: access.serverUrl,
      ...(access.auth.type === "basic"
        ? { credentials: { username: access.auth.username, password: access.auth.password }, authMethod: "Basic" as const }
        : { credentials: { accessToken: access.auth.token }, authMethod: "Bearer" as const }),
      defaultAccountType: "caldav",
      fetch: signInChecked(access.sameOriginOnly ? pinnedFetch(fetch, access.serverUrl) : fetch) as typeof globalThis.fetch,
    });
  } catch (error) {
    throw mapDavError(error, "CalDAV login");
  }
}

function mapDavError(error: unknown, what: string): IntegrationError {
  if (error instanceof IntegrationError) return error;
  if (error instanceof SignInRefused) return new IntegrationError("auth", `${what}: credentials rejected`, 401);
  const message = error instanceof Error ? error.message : "";
  if (/401|403|unauthori[sz]ed|invalid credentials/i.test(message)) return new IntegrationError("auth", `${what}: credentials rejected`);
  return toIntegrationError(error, what);
}

const calendarRef = (url: string) => ({ url }) as DAVCalendar;

function objectUrl(calendarUrl: string, uid: string): string {
  return new URL(`${encodeURIComponent(uid)}.ics`, calendarUrl.endsWith("/") ? calendarUrl : `${calendarUrl}/`).toString();
}

function toIcs(e: CalendarEventInput): string {
  return buildIcs({
    uid: e.uid,
    sequence: Math.floor(Date.now() / 1000), // monotonic so clients accept updates
    start: e.start,
    end: e.end,
    stamp: Date.now(),
    summary: e.title,
    description: e.description,
    location: e.location,
    organizer: e.organizer,
    attendees: e.attendees,
  });
}

/** A CalDAV calendar adapter for credentials of type C; `access` says how to reach the account. */
export function davCalendar<C>(access: (ctx: ProviderContext<C>) => DavAccess): CalendarAdapter<C> {
  const connect = (ctx: ProviderContext<C>) => client(access(ctx), ctx.fetch);
  const adapter: CalendarAdapter<C> = {
    async listCalendars(ctx) {
      const dav = await connect(ctx);
      try {
        const calendars = await dav.fetchCalendars();
        return calendars
          .filter((c) => !c.components || c.components.includes("VEVENT"))
          .map((c) => ({
            externalId: c.url,
            name: typeof c.displayName === "string" && c.displayName ? c.displayName : new URL(c.url).pathname,
            color: c.calendarColor,
            readOnly: false,
          }));
      } catch (error) {
        throw mapDavError(error, "CalDAV list calendars");
      }
    },

    async getBusy(ctx, calendarIds, range) {
      const dav = await connect(ctx);
      const out: Record<string, ReturnType<typeof busyFromIcs>> = {};
      for (const url of calendarIds) {
        try {
          const objects = await dav.fetchCalendarObjects({
            calendar: calendarRef(url),
            timeRange: { start: new Date(range.start).toISOString(), end: new Date(range.end).toISOString() },
          });
          const data = objects.map((o) => o.data).filter((d): d is string => typeof d === "string" && d.includes("BEGIN:VCALENDAR"));
          out[url] = data.length ? busyFromIcs(data, range, range.timeZone) : [];
        } catch (error) {
          throw mapDavError(error, "CalDAV calendar-query");
        }
      }
      return out;
    },

    async createEvent(ctx, calendarId, e) {
      const dav = await connect(ctx);
      const url = objectUrl(calendarId, e.uid);
      let res: Response;
      try {
        res = await dav.createCalendarObject({ calendar: calendarRef(calendarId), filename: `${encodeURIComponent(e.uid)}.ics`, iCalString: toIcs(e) });
      } catch (error) {
        throw mapDavError(error, "CalDAV create");
      }
      // 412: the object already exists (a retried create) – update it instead.
      if (res.status === 412) return adapter.updateEvent!(ctx, calendarId, url, e);
      await ensureOk(res, "CalDAV create");
      return { externalId: url };
    },

    async updateEvent(ctx, _calendarId, externalId, e) {
      const dav = await connect(ctx);
      try {
        await ensureOk(await dav.updateCalendarObject({ calendarObject: { url: externalId, data: toIcs(e) } }), "CalDAV update");
      } catch (error) {
        throw mapDavError(error, "CalDAV update");
      }
      return { externalId };
    },

    async deleteEvent(ctx, _calendarId, externalId) {
      const dav = await connect(ctx);
      let res: Response;
      try {
        res = await dav.deleteCalendarObject({ calendarObject: { url: externalId } });
      } catch (error) {
        throw mapDavError(error, "CalDAV delete");
      }
      if (res.status === 404) return;
      await ensureOk(res, "CalDAV delete");
    },
  };
  return adapter;
}

export const caldavCalendar = davCalendar<CaldavCredential>(({ credential }) => ({
  serverUrl: credential.serverUrl,
  auth: { type: "basic", username: credential.username, password: credential.password },
}));

export const caldav: ProviderDefinition<CaldavCredential> = {
  id: "caldav",
  name: "CalDAV (iCloud, Fastmail, Nextcloud…)",
  auth: "caldav",
  credentialSchema: caldavCredentialSchema,
  calendar: caldavCalendar,
};

// ---------------------------------------------------------------------------- ICS feed (INT-005)

export const icsFeedCredentialSchema = z.object({ url: z.string().url() });
export type IcsFeedCredential = z.infer<typeof icsFeedCredentialSchema>;

/** A feed has exactly one calendar. Its id is opaque: the secret feed URL stays encrypted. */
export const ICS_FEED_CALENDAR_ID = "feed";

export const icsFeedCalendar: CalendarAdapter<IcsFeedCredential> = {
  async listCalendars(ctx) {
    const url = new URL(ctx.credential.url);
    return [{ externalId: ICS_FEED_CALENDAR_ID, name: `${url.hostname} (read-only feed)`, readOnly: true }];
  },
  async getBusy(ctx, calendarIds, range) {
    const res = await ensureOk(await ctx.fetch(ctx.credential.url, { headers: { accept: "text/calendar" } }), "ICS feed");
    const busy = busyFromIcs(await res.text(), range, range.timeZone);
    return Object.fromEntries(calendarIds.map((id) => [id, busy]));
  },
};

export const icsFeed: ProviderDefinition<IcsFeedCredential> = {
  id: "ics_feed",
  name: "ICS feed (read-only)",
  auth: "ics_url",
  credentialSchema: icsFeedCredentialSchema,
  calendar: icsFeedCalendar,
};
