import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatName, StatTile } from "./stat-tile";

describe("StatTile", () => {
  it("may shrink in a grid, so what it holds is cut where it says", () => {
    expect(renderToStaticMarkup(<StatTile label="Connections" value={1} />)).toMatch(/^<div class="flex min-w-0 /);
  });

  it("shows a name part by part: each whole, cut with its full text as its title, wrapping between them", () => {
    const html = renderToStaticMarkup(<StatName parts={["Work", "calendars.example.org:5232"]} />);
    expect(html).toMatch(/^<span class="flex min-w-0 flex-wrap gap-x-1.5 text-base">/);
    expect(html).toContain('<span title="Work" class="min-w-0 truncate">Work</span><span class="shrink-0 whitespace-pre"> ·</span>');
    expect(html).toContain('<span title="calendars.example.org:5232" class="min-w-0 truncate">calendars.example.org:5232</span>');
  });
});
