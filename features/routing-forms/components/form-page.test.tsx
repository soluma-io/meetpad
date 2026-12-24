import { isValidElement, type ReactElement, type ReactNode } from "react";
import { createTranslator } from "use-intl/core";
import { describe, expect, it, vi } from "vitest";
import type { DbOrTx } from "@/db/client";
import enForms from "@/messages/en/routing-forms.json";
import type { CsvResponse } from "../server/csv";
import type { RoutingFormRow } from "../server/service";

vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async (namespace: string) => createTranslator({ locale: "en", messages: { routingForms: enForms }, namespace: namespace as "routingForms" }),
}));
vi.mock("server-only", () => ({}));
vi.mock("../server/overview", () => ({ responseTitles: async () => ({}) }));
vi.mock("../server/service", () => ({ listEventTypeOptions: async () => [] }));
vi.mock("../server/actions", () => ({ createRoutingFormAction: vi.fn(), saveRoutingFormAction: vi.fn() }));
vi.mock("@/lib/tenant/origin", () => ({ organizationAppUrl: async () => "https://cal.test" }));

const { RoutingFormView } = await import("./form-page");

const form = { id: "f1", name: "Intake", teamId: null, ownerUserId: "u1", fields: [{ key: "company", label: "Company", type: "text", required: true }], rules: [], fallback: { kind: "message", message: "Thanks" }, disabled: false } as unknown as RoutingFormRow;
const row = (id: string, at: string): CsvResponse => ({ id, createdAt: new Date(at), answers: { company: id }, trace: [], matchedRuleId: null, action: { kind: "message", message: "Thanks" } });

/** The texts of the `<time>` elements the view draws, found in its element tree. */
function times(node: ReactNode): string[] {
  if (Array.isArray(node)) return node.flatMap(times);
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  if (el.type === "time") return [String(el.props.children)];
  return Object.values(el.props).flatMap((v) => (isValidElement(v) || Array.isArray(v) ? times(v as ReactNode) : []));
}

const view = (prefs: { locale: string; timeZone: string; hour12: boolean }) =>
  RoutingFormView({
    db: {} as DbOrTx,
    form,
    rows: [row("Acme", "2026-10-05T10:00:00Z"), row("Globex", "2026-12-31T23:30:00Z")],
    place: { crumbs: [], listHref: "/routing-forms" },
    owner: "you",
    prefs,
    query: { tab: "responses" },
  });

describe("the Responses tab", () => {
  it("writes each response's time in the reader's zone, language and clock, as the app's other lists do", async () => {
    expect(times(await view({ locale: "en", timeZone: "Asia/Tokyo", hour12: false }))).toEqual(["Oct 5, 2026, 19:00", "Jan 1, 2027, 08:30"]);
    expect(times(await view({ locale: "en", timeZone: "America/New_York", hour12: true }))).toEqual(["Oct 5, 2026, 6:00 AM", "Dec 31, 2026, 6:30 PM"]);
    expect(times(await view({ locale: "de", timeZone: "Europe/Berlin", hour12: false }))).toEqual(["05.10.2026, 12:00", "01.01.2027, 00:30"]);
  });
});
