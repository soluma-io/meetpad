import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NameParts } from "./name-parts";

describe("NameParts", () => {
  it("shows each part whole or cut with its full text as its title, wrapping between them; the separator is never cut", () => {
    const html = renderToStaticMarkup(<NameParts parts={["maya@example.test", "connected when you sign in"]} className="text-xs" />);
    expect(html).toBe(
      '<span class="flex min-w-0 flex-wrap gap-x-1.5 text-xs">' +
        '<span class="flex max-w-full min-w-0"><span title="maya@example.test" class="min-w-0 truncate">maya@example.test</span>' +
        '<span class="shrink-0 whitespace-pre"> ·</span></span>' +
        '<span class="flex max-w-full min-w-0"><span title="connected when you sign in" class="min-w-0 truncate">connected when you sign in</span></span>' +
        "</span>",
    );
  });

  it("leaves out an empty part and its separator", () => {
    const html = renderToStaticMarkup(<NameParts parts={["maya@example.test", ""]} />);
    expect(html).toContain('<span title="maya@example.test" class="min-w-0 truncate">maya@example.test</span></span></span>');
    expect(html).not.toContain("·");
  });
});
