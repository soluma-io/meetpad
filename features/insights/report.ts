import { addDays, formatDate, parseDate } from "@/lib/availability/tz";
import type { InsightsKind } from "./schemas";
import { dayCount } from "./range";
import { MAX_RANGE_DAYS } from "./schemas";

/** The downloads the report sheet offers: bookings by time, event type or member, why they were cancelled, and routing. */
export const BOOKING_REPORTS = ["over-time", "event-types", "members", "cancellations"] as const satisfies readonly InsightsKind[];
export const ROUTING_REPORTS = ["routing-forms", "routing-routes", "routing-hosts"] as const satisfies readonly InsightsKind[];
export type ReportKind = (typeof BOOKING_REPORTS)[number] | (typeof ROUTING_REPORTS)[number];

export const isRoutingReport = (kind: ReportKind) => (ROUTING_REPORTS as readonly string[]).includes(kind);

/** What a report sheet asks for. Empty strings are "all". */
export type ReportRequest = { kind: ReportKind; from: string; to: string; teamId: string | null; memberId: string; eventTypeId: string; formId: string };

/** The reports a scope offers: per member only for a team, routing only where there are forms. */
export function reportKinds(team: boolean, hasForms: boolean): ReportKind[] {
  return [...BOOKING_REPORTS.filter((k) => team || k !== "members"), ...(hasForms ? ROUTING_REPORTS : [])];
}

/** The last 30 days through `today` (`yyyy-MM-dd` in the person's zone). */
export function defaultRange(today: string): { from: string; to: string } {
  return { from: formatDate(addDays(parseDate(today), -29)), to: today };
}

/** What is wrong with the range, said as the field it belongs to; null when the download may go. */
export function rangeProblem(from: string, to: string): { field: "from" | "to"; problem: "missing" | "order" | "tooLong" } | null {
  if (!from) return { field: "from", problem: "missing" };
  if (!to) return { field: "to", problem: "missing" };
  if (to < from) return { field: "to", problem: "order" };
  if (dayCount(from, to) > MAX_RANGE_DAYS) return { field: "to", problem: "tooLong" };
  return null;
}

/**
 * The query the download sends: the filters that apply to the report, and no empty ones. A member and an
 * event type narrow bookings reports, a form narrows routing reports.
 */
export function reportQuery(r: ReportRequest): [string, string][] {
  const routing = isRoutingReport(r.kind);
  const pairs: [string, string | null][] = [
    ["from", r.from],
    ["to", r.to],
    ["teamId", r.teamId],
    ["memberId", !routing && r.teamId ? r.memberId : null],
    ["eventTypeId", routing ? null : r.eventTypeId],
    ["formId", routing ? r.formId : null],
  ];
  return pairs.filter((p): p is [string, string] => Boolean(p[1]));
}

export const reportPath = (kind: ReportKind) => `/api/insights/${kind}`;
