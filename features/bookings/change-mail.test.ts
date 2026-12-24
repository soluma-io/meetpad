import { describe, expect, it } from "vitest";
import { bulkMailCount, changeRecipients } from "./change-mail";

const booker = { id: "a1", name: "Bob Booker", email: "bob@example.com", isGuest: false };
const guest = { id: "a2", name: "", email: "ann@example.com", isGuest: true };
const b = { status: "accepted", attendees: [booker, guest], mailedHosts: [{ id: "h1", name: "Hana" }, { id: "h2", name: "Cy" }] };

describe("changeRecipients", () => {
  it("names the booker, each guest by address and every host, the viewer as you", () => {
    expect(changeRecipients(b, "h1", "you")).toEqual(["Bob Booker", "ann@example.com", "you", "Cy"]);
    expect(changeRecipients(b, "m9", "you")).toEqual(["Bob Booker", "ann@example.com", "Hana", "Cy"]);
  });
});

describe("bulkMailCount", () => {
  it("counts everyone on each booking for a cancel, but no one on a booking still awaiting payment", () => {
    expect(bulkMailCount([b, b], "cancel")).toBe(8);
    expect(bulkMailCount([b, { ...b, status: "awaiting_payment" }], "cancel")).toBe(4);
  });
  it("counts each booker for a new time and nobody for a no-show", () => {
    expect(bulkMailCount([b, { ...b, attendees: [guest] }], "reschedule")).toBe(1);
    expect(bulkMailCount([b], "noShow")).toBe(0);
  });
});
