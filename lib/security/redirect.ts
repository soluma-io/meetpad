/**
 * Returns `target` only if it is a same-origin absolute path; otherwise `fallback`.
 * Blocks open redirects such as `//evil.com`, `/\evil.com`, `https://evil.com` and
 * control-character tricks, judged by where the path resolves (so `/.//evil.com` is refused too).
 */
export function safeRedirectPath(target: unknown, fallback = "/home"): string {
  if (typeof target !== "string" || target.length === 0 || target.length > 2048) return fallback;
  if (!target.startsWith("/") || target.startsWith("//") || target.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\u007f\\]/.test(target)) return fallback;
  try {
    const base = "http://meetpad.invalid";
    const url = new URL(target, base);
    if (url.origin !== base) return fallback;
    // Dot segments resolve only here: "/.//host" comes out as "//host", which a browser reads as another site.
    if (url.pathname.startsWith("//")) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
