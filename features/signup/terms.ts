/** What the pricing page's links say: `/signup?plan=&billing=` (ADR-0024). Anything unknown gets the default, never an error. */

/** The plan people can start themselves. "dedicated" is arranged with a person (SELF_SERVE_DEMO_URL). */
export type Plan = "organization";
export type Interval = "monthly" | "yearly";

const first = (value: unknown): string => (typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : "").trim().toLowerCase();

export const isDedicated = (plan: unknown): boolean => first(plan) === "dedicated";

export function chosenTerms(params: { plan?: unknown; billing?: unknown }): { plan: Plan; interval: Interval } {
  return { plan: "organization", interval: ["yearly", "annual", "annually", "year"].includes(first(params.billing)) ? "yearly" : "monthly" };
}

const TIME_ZONES = new Set([...Intl.supportedValuesOf("timeZone"), "UTC"]);
/** The browser's time zone, when it is one we know. */
export const knownTimeZone = (value: unknown): string | null => (typeof value === "string" && TIME_ZONES.has(value) ? value : null);
