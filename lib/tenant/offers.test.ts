import { describe, expect, it } from "vitest";
import { baseDomainFor, baseDomainsOf, chooseOffer, effectiveOffer, NO_OFFERS, parseBaseDomains, parsePairs, type PlatformOffers, senderFor, senderFrom } from "./offers";

const SMTP_FROM = "Soluma Meet <no-reply@soluma.io>";

const offers: PlatformOffers = {
  domains: { hosted: "meetpad.app", soluma: "meet.soluma.io" },
  defaultOffer: "hosted",
  defaultBaseDomain: "meetpad.app",
  senders: { hosted: '"MeetPad" <no-reply@soluma.io>' },
};

describe("parseBaseDomains", () => {
  it("reads offer=domain pairs in order, lower case", () => {
    expect(parseBaseDomains("hosted=meetpad.app, soluma=Meet.Soluma.io")).toEqual({ hosted: "meetpad.app", soluma: "meet.soluma.io" });
    expect(Object.keys(parseBaseDomains("soluma=meet.soluma.io,hosted=meetpad.app") as object)).toEqual(["soluma", "hosted"]);
  });

  it("says what is wrong", () => {
    expect(parseBaseDomains("meetpad.app")).toMatch(/not offer=value/);
    expect(parseBaseDomains("Hosted=meetpad.app")).toMatch(/not offer=value|lower-case/);
    expect(parseBaseDomains("hosted=meetpad")).toMatch(/must be a domain name/);
    expect(parseBaseDomains("hosted=https://meetpad.app")).toMatch(/must be a domain name/);
    expect(parseBaseDomains("a=meetpad.app,a=meet.soluma.io")).toMatch(/listed twice/);
    expect(parseBaseDomains("a=meetpad.app,b=meetpad.app")).toMatch(/two offers/);
    expect(parseBaseDomains("a=meetpad.app,b=eu.meetpad.app")).toMatch(/inside one another/);
    expect(parseBaseDomains("a=eu.meetpad.app,b=meetpad.app")).toMatch(/inside one another/);
    expect(parseBaseDomains(" ")).toBe("is empty");
    expect(parseBaseDomains(" , ")).toMatch(/not offer=value/);
  });
});

describe("parsePairs", () => {
  it("keeps a comma inside a value", () => {
    expect(parsePairs('hosted="MeetPad, Inc." <a@b.co>,soluma=x')).toEqual([
      ["hosted", '"MeetPad, Inc." <a@b.co>'],
      ["soluma", "x"],
    ]);
  });
});

describe("senderFrom", () => {
  it("takes a name and address, a bare address, or a bare name with SMTP_FROM's address", () => {
    expect(senderFrom("MeetPad <hello@meetpad.app>", SMTP_FROM)).toBe('"MeetPad" <hello@meetpad.app>');
    expect(senderFrom('"MeetPad" <hello@meetpad.app>', SMTP_FROM)).toBe('"MeetPad" <hello@meetpad.app>');
    expect(senderFrom("hello@meetpad.app", SMTP_FROM)).toBe("hello@meetpad.app");
    expect(senderFrom("MeetPad", SMTP_FROM)).toBe('"MeetPad" <no-reply@soluma.io>');
    expect(senderFrom("MeetPad", "no-reply@soluma.io")).toBe('"MeetPad" <no-reply@soluma.io>');
  });

  it("refuses what isn't a sender", () => {
    expect(senderFrom("MeetPad <not-an-address>", SMTP_FROM)).toHaveProperty("error");
    expect(senderFrom("Mee<t>pad", SMTP_FROM)).toHaveProperty("error");
    expect(senderFrom("x".repeat(65), SMTP_FROM)).toHaveProperty("error");
  });
});

describe("an organization's offer", () => {
  it("is its own when configured, else the default", () => {
    expect(effectiveOffer(offers, "soluma")).toBe("soluma");
    expect(effectiveOffer(offers, null)).toBe("hosted");
    expect(effectiveOffer(offers, "gone")).toBe("hosted");
    expect(effectiveOffer(NO_OFFERS, "soluma")).toBeNull();
  });

  it("picks its base domain, or the single PLATFORM_BASE_DOMAIN without offers", () => {
    expect(baseDomainFor(offers, "soluma")).toBe("meet.soluma.io");
    expect(baseDomainFor(offers, null)).toBe("meetpad.app");
    expect(baseDomainFor({ ...NO_OFFERS, defaultBaseDomain: "meet.example.com" }, null)).toBe("meet.example.com");
    expect(baseDomainFor(NO_OFFERS, null)).toBeNull();
  });

  it("picks its sender, else SMTP_FROM", () => {
    expect(senderFor(offers, "hosted", SMTP_FROM)).toBe('"MeetPad" <no-reply@soluma.io>');
    expect(senderFor(offers, null, SMTP_FROM)).toBe('"MeetPad" <no-reply@soluma.io>');
    expect(senderFor(offers, "soluma", SMTP_FROM)).toBe(SMTP_FROM);
    expect(senderFor(NO_OFFERS, null, SMTP_FROM)).toBe(SMTP_FROM);
    // Only the offers' own names, never an object's inherited ones.
    const odd: PlatformOffers = { domains: { constructor: "x.example.com" }, defaultOffer: "constructor", defaultBaseDomain: "x.example.com", senders: {} };
    expect(senderFor(odd, "constructor", SMTP_FROM)).toBe(SMTP_FROM);
    expect(baseDomainFor(NO_OFFERS, "constructor")).toBeNull();
  });

  it("lists every base domain once", () => {
    expect(baseDomainsOf(offers)).toEqual(["meetpad.app", "meet.soluma.io"]);
    expect(baseDomainsOf({ ...NO_OFFERS, defaultBaseDomain: "meet.example.com" })).toEqual(["meet.example.com"]);
    expect(baseDomainsOf(NO_OFFERS)).toEqual([]);
  });
});

describe("chooseOffer", () => {
  it("takes a configured offer, or the default when none is asked for", () => {
    expect(chooseOffer(offers, "soluma")).toEqual({ offer: "soluma" });
    expect(chooseOffer(offers, " Soluma ")).toEqual({ offer: "soluma" });
    expect(chooseOffer(offers, undefined)).toEqual({ offer: "hosted" });
    expect(chooseOffer(NO_OFFERS, undefined)).toEqual({ offer: null });
  });

  it("refuses an offer the server doesn't have", () => {
    expect(chooseOffer(offers, "gold")).toEqual({ error: "offer: one of hosted, soluma" });
    expect(chooseOffer(NO_OFFERS, "hosted")).toEqual({ error: "offer: this server has no offers (set PLATFORM_BASE_DOMAINS)" });
  });
});
