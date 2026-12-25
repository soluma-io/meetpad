import { NextIntlClientProvider } from "next-intl";
import { Children, type ComponentProps, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttributeFilter } from "@/db/schema/attributes";
import deAttributes from "@/messages/de/attributes.json";
import deRouting from "@/messages/de/routing-forms.json";
import enAttributes from "@/messages/en/attributes.json";
import enRouting from "@/messages/en/routing-forms.json";
import { AttributeFilterEditor, type FilterAttribute } from "./attribute-filter-editor";

// The unit tests have no DOM: each button's click handler is kept, in the order drawn, by the text it shows (an icon
// button's by "icon: " and its label), and run as a click would run it.
const clicks = new Map<string, (() => void)[]>();
const click = (name: string) => clicks.get(name)?.[0]?.();
const textOf = (children: ReactNode): string =>
  Children.toArray(children)
    .map((c) => (typeof c === "string" ? c : isValidElement<{ children?: ReactNode }>(c) ? textOf(c.props.children) : ""))
    .join("");
vi.mock("@/components/ui/button", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/components/ui/button")>();
  return {
    ...real,
    Button: (props: ComponentProps<typeof real.Button>) => {
      const name = textOf(props.children) || `icon: ${props["aria-label"]}`;
      if (props.onClick) clicks.set(name, [...(clicks.get(name) ?? []), () => props.onClick?.({} as never)]);
      return <real.Button {...props} />;
    },
  };
});

const dept: FilterAttribute = { id: "dept", name: "Department", type: "single_select", options: [{ id: "s", value: "Sales" }] };
const onGone: AttributeFilter = { match: "all", conditions: [{ attributeId: "gone", operator: "in", value: { kind: "options", optionIds: ["x"] } }] };
const both: AttributeFilter = {
  match: "all",
  conditions: [onGone.conditions[0], { attributeId: "dept", operator: "in", value: { kind: "options", optionIds: ["s"] } }],
};

function render(attributes: FilterAttribute[], value: AttributeFilter | null, onChange: (next: AttributeFilter | null) => void = () => {}, locale: "en" | "de" = "en") {
  clicks.clear();
  const messages = locale === "de" ? { attributes: deAttributes, routingForms: deRouting } : { attributes: enAttributes, routingForms: enRouting };
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <AttributeFilterEditor id="f" attributes={attributes} value={value} onChange={onChange} />
    </NextIntlClientProvider>,
  );
}

/** Each condition row's text, tags dropped. */
const rows = (html: string) =>
  html
    .split('<div class="grid ')
    .slice(1)
    .map((r) => r.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));

describe("a condition on an attribute that was deleted", () => {
  beforeEach(() => clicks.clear());

  it("with no attribute left, says so, offers only Remove condition, and no Add condition", () => {
    const html = render([], onGone);
    expect(rows(html)[0]).toContain("This condition uses an attribute that was deleted. Remove it.");
    expect(html).not.toContain("pick another attribute");
    // The Attribute select is described by the message.
    const describedBy = html.match(/id="f-c0-attribute"[^>]*aria-describedby="([^"]+)"|aria-describedby="([^"]+)"[^>]*id="f-c0-attribute"/);
    expect(describedBy).not.toBeNull();
    expect(html).toContain(`id="${describedBy?.[1] ?? describedBy?.[2]}"`);
    // A visible, labelled button, not only an icon.
    expect(html).toMatch(/<button[^>]*>(<svg[^]*?<\/svg>)?Remove condition<\/button>/);
    expect(html).not.toContain("Add condition");
  });

  it("Remove condition clears the filter, and the message goes", () => {
    let next: AttributeFilter | null | undefined;
    render([], onGone, (v) => (next = v));
    click("Remove condition");
    expect(next).toBeNull();
    expect(render([], next ?? null)).not.toContain("was deleted");
  });

  it("with others left, says so on that row only, and that another can be picked", () => {
    const [gone, kept] = rows(render([dept], both));
    expect(gone).toContain("This condition uses an attribute that was deleted. Remove it, or pick another attribute.");
    expect(kept).not.toContain("was deleted");
    expect(kept).toContain("Sales");
  });

  it("Remove condition on that row keeps the other condition", () => {
    let next: AttributeFilter | null | undefined;
    render([dept], both, (v) => (next = v));
    click("Remove condition");
    expect(next).toEqual({ match: "all", conditions: [both.conditions[1]] });
  });

  it("says nothing for a condition on an attribute the team has", () => {
    const html = render([dept], { match: "all", conditions: [both.conditions[1]] });
    expect(html).not.toContain("was deleted");
    expect(html).toContain("Add condition");
  });

  it("in German", () => {
    expect(render([], onGone, () => {}, "de")).toContain("Diese Bedingung verwendet ein Attribut, das gelöscht wurde. Entfernen Sie sie.");
    expect(render([dept], both, () => {}, "de")).toContain(
      "Diese Bedingung verwendet ein Attribut, das gelöscht wurde. Entfernen Sie sie oder wählen Sie ein anderes Attribut.",
    );
  });
});
