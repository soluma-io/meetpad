import { FALLBACK_LOCALE, isLocale, type Locale } from "./config";

export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  return header
    .split(",")
    .slice(0, 50)
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const weight = q ? Number(q.slice(2)) : 1;
      return { tag: tag.trim(), weight: Number.isFinite(weight) ? weight : 0, index };
    })
    .filter((e) => e.tag && e.tag !== "*" && e.weight > 0)
    .toSorted((a, b) => b.weight - a.weight || a.index - b.index)
    .slice(0, 20)
    .map((e) => e.tag);
}

export function matchLocale(tag: string | null | undefined): Locale | null {
  if (!tag) return null;
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    const language = canonical ? new Intl.Locale(canonical).language : "";
    return isLocale(language) ? language : null;
  } catch {
    return null;
  }
}

export function negotiateLocale(header: string | null | undefined): Locale | null {
  for (const tag of parseAcceptLanguage(header)) {
    const match = matchLocale(tag);
    if (match) return match;
  }
  return null;
}

export type LocaleSources = {
  param?: string | null;
  userLocale?: string | null;
  acceptLanguage?: string | null;
  instanceDefault?: string | null;
  envDefault?: string | null;
};

export function defaultLocale(instanceDefault?: string | null, envDefault?: string | null): Locale {
  return matchLocale(instanceDefault) ?? matchLocale(envDefault) ?? FALLBACK_LOCALE;
}

export function resolveLocale(s: LocaleSources): Locale {
  return (
    matchLocale(s.param) ??
    matchLocale(s.userLocale) ??
    negotiateLocale(s.acceptLanguage) ??
    defaultLocale(s.instanceDefault, s.envDefault)
  );
}

/** A language tag written the canonical way ("en-gb" → "en-GB"); null when it isn't one. */
export function canonicalTag(tag: string): string | null {
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? null;
  } catch {
    return null;
  }
}

export function bookerLocaleTag(page: Locale, browserTag: string | null | undefined): string {
  if (matchLocale(browserTag) !== page) return page;
  try {
    return Intl.getCanonicalLocales(browserTag as string)[0] ?? page;
  } catch {
    return page;
  }
}
