// The shape of a mail built in fixed English: its words sit in helpers the props call, as the
// booking-changed mail's did before it was worded from the catalogs. Read by testing.test.ts only.
import { helperAnswer } from "./outgoing-helper";
import { reexportedAnswer, helperLine } from "./outgoing-reexport";

type Update = { title: string; change: "location" | "guests"; location?: string };

const LOG_ONLY = "Never shown";

function updateBody(u: Update): string {
  const what = u.change === "location" ? "The location of this booking changed." : "Guests were added to this booking.";
  return [what, "", u.title, `Where: ${u.location ?? "to be announced"}`, "", "The attached invitation replaces the earlier one."].join("\n");
}

export function mail(u: Update, checked: boolean) {
  if (!u.title) throw new Error("A title is required");
  console.info(LOG_ONLY);
  return {
    to: "a@example.com",
    template: "workflow",
    props: { subject: `Updated: ${u.title}`, body: updateBody(u), method: "REQUEST", zone: "UTC", answer: helperAnswer(checked) },
  };
}

// The same, written shorter: props by shorthand, the template's name `as const`, words through a re-export.
export function shortMail(checked: boolean) {
  const props = { body: `${helperLine()} ${reexportedAnswer(checked)}`, note: "see you then." };
  return { to: "a@example.com", template: "workflow" as const, props };
}
