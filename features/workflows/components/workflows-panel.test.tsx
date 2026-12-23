import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import { WorkflowsPanel } from "./workflows-panel";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/event-types/et1/workflows",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/event-types/server/extras-actions", () => ({ deleteWorkflowAction: vi.fn(), saveWorkflowAction: vi.fn(), toggleWorkflowAction: vi.fn() }));
vi.mock("../server/team-actions", () => ({ deleteTeamWorkflowAction: vi.fn(), saveTeamWorkflowAction: vi.fn(), toggleTeamWorkflowAction: vi.fn() }));

const html = (node: ReactNode, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {node}
    </NextIntlClientProvider>,
  );

describe("WorkflowsPanel", () => {
  it("says so when an event type has no workflow, in English and German", () => {
    expect(html(<WorkflowsPanel inEditor scope={{ kind: "event_type", id: "et1" }} workflows={[]} />)).toContain("No workflow sends email for this event type.");
    expect(html(<WorkflowsPanel inEditor scope={{ kind: "event_type", id: "et1" }} workflows={[]} />, "de")).toContain(
      "Kein Workflow sendet E-Mails für diese Terminart.",
    );
  });

  it("says so when a team has no workflow", () => {
    expect(html(<WorkflowsPanel newInTopBar scope={{ kind: "team", id: "t1" }} workflows={[]} />)).toContain("No workflow sends email for this team’s event types.");
  });

  it("in the editor, keeps the heading's line as tall as its add button on a phone (the button never covers the description)", () => {
    const out = html(<WorkflowsPanel inEditor scope={{ kind: "event_type", id: "et1" }} workflows={[]} />);
    const head = out.match(/<div data-section-head="true" class="([^"]*)"/)?.[1] ?? "";
    expect(head.split(" ")).not.toContain("h-6");
    expect(head.split(" ")).toContain("medium:h-6");
  });
});
