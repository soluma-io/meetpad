import { describe, expect, it } from "vitest";
import { isProtectedPath, isSignInHostPath } from "./protected-paths";

describe("isProtectedPath", () => {
  it.each(["/home", "/calendars", "/settings", "/admin/users", "/event-types/new", "/availability", "/availability/calendars", "/availability/time-off", "/availability/limits", "/bookings", "/teams", "/teams/t1", "/routing-forms/f1"])(
    "%s needs a session",
    (path) => expect(isProtectedPath(path)).toBe(true),
  );

  // A person who took `home` or `calendars` as a username before 0.13 keeps public event pages.
  it.each(["/", "/ada", "/ada/intro", "/home/intro", "/calendars/intro", "/homepage", "/login", "/team/acme", "/booking/abc"])(
    "%s is public",
    (path) => expect(isProtectedPath(path)).toBe(false),
  );
});

describe("isSignInHostPath", () => {
  it.each(["/login", "/signup", "/forgot-password", "/reset-password", "/two-factor", "/two-factor/setup", "/check-email", "/join/tok", "/home", "/settings/general", "/bookings"])(
    "%s lives on the sign-in host",
    (path) => expect(isSignInHostPath(path)).toBe(true),
  );

  it.each(["/", "/ada", "/ada/intro", "/team/acme", "/booking/abc", "/forms/f1", "/loginhelp", "/joined", "/embed.js"])(
    "%s is served on a custom domain",
    (path) => expect(isSignInHostPath(path)).toBe(false),
  );
});
