import { expect, it } from "vitest";
import { collectOutgoingText, collectServerText } from "./testing";

it("collects every sentence-like literal, maps included", () => {
  const texts = collectServerText("lib/i18n/fixtures/actions-sample.ts").map((t) => t.text);
  expect(texts).toEqual(expect.arrayContaining([
    "Sorry, that time was just taken. Please pick another one.",
    "Name is required",
    "Enter the endpoint URL",
    "Use an https:// address",
  ]));
  expect(texts).not.toContain("SLOT_UNAVAILABLE");
  expect(texts).not.toContain("booking.created");
});

it("finds a mail's fixed English in the helpers its props call, imported ones too", () => {
  const texts = collectOutgoingText(["lib/i18n/fixtures/outgoing-mail.ts"], []).map((t) => t.text);
  expect(texts.sort()).toEqual([
    "Guests were added to this booking.",
    "The attached invitation replaces the earlier one.",
    "The location of this booking changed.",
    "Updated: {0}",
    "Where: {0}",
    "Yes",
    "No",
    "to be announced",
    // shortMail: shorthand props, a template `as const`, a re-export, lower-case words with punctuation.
    "see you then.",
    "can't be reached.",
  ].sort());
});

it("follows a named root (a calendar event's or a text message's builder)", () => {
  const texts = collectOutgoingText([], ["lib/i18n/fixtures/outgoing-helper.ts#helperAnswer"]).map((t) => t.text);
  expect(texts).toEqual(["Yes", "No"]);
});
