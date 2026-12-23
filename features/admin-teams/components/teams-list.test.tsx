import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import type { AdminTeamRow } from "../server/list";
import { TeamsList } from "./teams-list";

const html = (node: ReactNode, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {node}
    </NextIntlClientProvider>,
  );

const row: AdminTeamRow = { id: "t1", name: "Support", slug: "support", logoUrl: null, members: 2, managers: ["Ana"], eventTypes: 1, isPrivate: false };

describe("an administrator's Teams", () => {
  it("names a hosted organization, not the server, whether it has teams or not", () => {
    for (const rows of [[], [row]] as AdminTeamRow[][]) {
      const out = html(<TeamsList rows={rows} organization="Robin Studio" />);
      expect(out).toContain("Every team in Robin Studio.");
      expect(out).not.toContain("on this server");
    }
    expect(html(<TeamsList rows={[]} organization="Robin Studio" />, "de")).toContain("Alle Teams in Robin Studio.");
  });

  it("speaks of the server where it serves one organization", () => {
    expect(html(<TeamsList rows={[]} />)).toContain("Every team on this server.");
  });
});
