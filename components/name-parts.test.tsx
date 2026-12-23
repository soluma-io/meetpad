import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NameParts } from "./name-parts";

describe("NameParts", () => {
  it("shows each part whole or cut with its full text as its title, wrapping between them", () => {
    const html = renderToStaticMarkup(<NameParts parts={["maya@example.test", "connected when you sign in"]} className="text-xs" />);
    expect(html).toBe(
      '<span class="flex min-w-0 flex-wrap gap-x-1.5 text-xs">' +
        '<span title="maya@example.test" class="max-w-full min-w-0 truncate">maya@example.test ·</span>' +
        '<span title="connected when you sign in" class="max-w-full min-w-0 truncate">connected when you sign in</span>' +
        "</span>",
    );
  });

  it("leaves out an empty part and its separator", () => {
    const html = renderToStaticMarkup(<NameParts parts={["maya@example.test", ""]} />);
    expect(html).toContain('<span title="maya@example.test" class="max-w-full min-w-0 truncate">maya@example.test</span></span>');
    expect(html).not.toContain("·");
  });
});
