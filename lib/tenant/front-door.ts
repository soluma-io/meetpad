import { getEnv } from "@/lib/env";
import type { SelfServe } from "@/lib/env-hosted";
import { originForHost } from "./domains";
import { FRONT_DOOR_PATH } from "./front-door-path";
import { isMultiTenant } from "./mode";

/**
 * The front door (ADR-0024): where people sign their own organization up, /start on a host of no
 * organization (SELF_SERVE_URL). Nothing behind it can read one: `proxy.ts` lets only the paths
 * below through, marks the request, and sends everything else on that host to the app's own not-found
 * page (404).
 */

/** Set by `proxy.ts` on the front door's requests (a client's copy is always removed). Its pages and handlers answer only with it. */
export const FRONT_DOOR_HEADER = "x-meetpad-front-door";

/** The page or handler behind each of its addresses, as they go on after /start. The underscore keeps the folder from being a username's booking page. */
const PAGES: Record<string, string> = {
  "": "/front_door/signup",
  "/organization": "/front_door/organization",
  "/login": "/front_door/login",
};
const PROVIDER = /^\/api\/signup\/(google|microsoft)$/;
/** The address registered at Google and Microsoft, for sign-ups and every organization's sign-ins. */
const PROVIDER_CALLBACK = /^\/api\/auth\/callback\/(google|microsoft)$/;
/** The icons of MeetPad itself: without an organization they are the built-in ones. */
const ASSET = /^\/(brand|api\/branding)\//;

/** Self-serve's configuration, or null where people can't sign an organization up. */
export function selfServe(): SelfServe | null {
  if (!isMultiTenant() || !process.env.SELF_SERVE_URL?.trim()) return null;
  return getEnv().selfServe ?? null;
}

/** Self-serve's configuration for a request `proxy.ts` let in at the front door; null anywhere else, where its pages and actions don't exist. */
export function frontDoorOf(headers: Pick<Headers, "get">): SelfServe | null {
  return headers.get(FRONT_DOOR_HEADER) === "1" ? selfServe() : null;
}

/** Where a path of the front door is served from, or null when it has no such page. */
export function frontDoorTarget(pathname: string): string | null {
  if (!pathname.startsWith(FRONT_DOOR_PATH)) return null;
  const path = pathname.slice(FRONT_DOOR_PATH.length);
  if (Object.hasOwn(PAGES, path)) return PAGES[path];
  if (PROVIDER.test(path) || ASSET.test(path)) return path;
  const callback = PROVIDER_CALLBACK.exec(path);
  return callback ? `/api/signup/callback/${callback[1]}` : null;
}

/** An address of the app's own (an icon), as a page shown at the front door has to ask for it. */
export const frontDoorHref = (path: string): string => `${FRONT_DOOR_PATH}${path}`;

/** Where its forms may lead: the new organization's own host (the last step signs its first administrator in there). */
export const frontDoorFormTargets = (config: SelfServe): string[] => [originForHost(`*.${config.baseDomain}`, config.url)];
