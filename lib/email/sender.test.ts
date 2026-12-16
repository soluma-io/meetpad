import { describe, expect, it } from "vitest";
import { addressOf, displayNameOf, fromHeader, headerSafeName } from "./sender";

describe("headerSafeName", () => {
  it("removes quotes, backslashes, angle brackets and line breaks", () => {
    expect(headerSafeName('Acme "Support"\\ <x@y>\r\nBcc: z@z')).toBe("Acme Support x@y Bcc: z@z");
  });

  it("collapses whitespace, trims and caps the length", () => {
    expect(headerSafeName("  Acme \t  Meet  ")).toBe("Acme Meet");
    expect(headerSafeName("x".repeat(200))).toHaveLength(64);
    expect(headerSafeName("\u0000\u0007")).toBe("");
  });
});

describe("addressOf / displayNameOf", () => {
  it("reads both forms of SMTP_FROM", () => {
    expect(addressOf("MeetPad <no-reply@x.test>")).toBe("no-reply@x.test");
    expect(addressOf("no-reply@x.test")).toBe("no-reply@x.test");
    expect(displayNameOf('"Soluma Meet" <no-reply@x.test>')).toBe("Soluma Meet");
    expect(displayNameOf("MeetPad <no-reply@x.test>")).toBe("MeetPad");
    expect(displayNameOf("no-reply@x.test")).toBeUndefined();
    expect(displayNameOf("<no-reply@x.test>")).toBeUndefined();
  });
});

describe("fromHeader", () => {
  it("is today's sender on a server with one organization", () => {
    expect(fromHeader({ from: "MeetPad <no-reply@x.test>", organizationName: "Acme" })).toBe("MeetPad <no-reply@x.test>");
    expect(fromHeader({ from: "no-reply@x.test" })).toBe("no-reply@x.test");
    expect(fromHeader({ from: "MeetPad <no-reply@x.test>", fromName: "Acme Support" })).toBe('"Acme Support" <no-reply@x.test>');
  });

  it("names the organization via the app on a server with several", () => {
    expect(fromHeader({ multiTenant: true, from: "Soluma Meet <no-reply@x.test>", organizationName: "Acme" })).toBe('"Acme via Soluma Meet" <no-reply@x.test>');
    expect(fromHeader({ multiTenant: true, from: "no-reply@x.test", organizationName: "Beta" })).toBe('"Beta via MeetPad" <no-reply@x.test>');
    // No organization name (its own SMTP): the sender as configured.
    expect(fromHeader({ multiTenant: true, from: "Acme <mail@acme.test>" })).toBe("Acme <mail@acme.test>");
  });

  it("keeps the plain sender when the organization's name is the sender's own brand", () => {
    // Soluma's own mail on meet.soluma.io (organization "Soluma", SMTP_FROM "Soluma Meet <...>").
    expect(fromHeader({ multiTenant: true, from: "Soluma Meet <no-reply@soluma.io>", organizationName: "Soluma" })).toBe("Soluma Meet <no-reply@soluma.io>");
    expect(fromHeader({ multiTenant: true, from: '"Soluma Meet" <no-reply@soluma.io>', organizationName: "soluma meet" })).toBe('"Soluma Meet" <no-reply@soluma.io>');
    expect(fromHeader({ multiTenant: true, from: "MeetPad <no-reply@x.test>", organizationName: " MEETPAD " })).toBe("MeetPad <no-reply@x.test>");
    // Only a whole leading word counts: "Sol" is not Soluma's brand.
    expect(fromHeader({ multiTenant: true, from: "Soluma Meet <no-reply@soluma.io>", organizationName: "Sol" })).toBe('"Sol via Soluma Meet" <no-reply@soluma.io>');
    expect(fromHeader({ multiTenant: true, from: "Soluma Meet <no-reply@soluma.io>", organizationName: "Soluma Partners" })).toBe('"Soluma Partners via Soluma Meet" <no-reply@soluma.io>');
    // A workflow step's own name still says through whom it comes.
    expect(fromHeader({ multiTenant: true, from: "Soluma Meet <no-reply@soluma.io>", organizationName: "Soluma", fromName: "Soluma Support" })).toBe('"Soluma Support via Soluma Meet" <no-reply@soluma.io>');
    expect(fromHeader({ multiTenant: true, from: "Soluma Meet <no-reply@soluma.io>", organizationName: "Acme", fromName: "Soluma" })).toBe('"Soluma via Soluma Meet" <no-reply@soluma.io>');
    // Without a display name the app is "MeetPad", which an organization "Acme" is not.
    expect(fromHeader({ multiTenant: true, from: "no-reply@x.test", organizationName: "MeetPad" })).toBe('"MeetPad via MeetPad" <no-reply@x.test>');
  });

  it("never lets a workflow step send under a bare name of its choosing on a server with several", () => {
    expect(fromHeader({ multiTenant: true, from: "no-reply@x.test", organizationName: "Acme", fromName: "PayPal" })).toBe('"PayPal via MeetPad" <no-reply@x.test>');
    expect(fromHeader({ multiTenant: true, from: "Acme <mail@acme.test>", fromName: "Acme Support" })).toBe('"Acme Support via Acme" <mail@acme.test>');
  });

  it("keeps names header-safe", () => {
    expect(fromHeader({ multiTenant: true, from: "no-reply@x.test", organizationName: 'Evil"\r\nBcc: a@b <x>' })).toBe('"Evil Bcc: a@b x via MeetPad" <no-reply@x.test>');
    expect(fromHeader({ from: "no-reply@x.test", fromName: '"\\' })).toBe("no-reply@x.test");
    expect(fromHeader({ multiTenant: true, from: "no-reply@x.test", organizationName: '"' })).toBe("no-reply@x.test");
  });
});
