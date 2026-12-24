import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { membership, user } from "@/db/schema";
import { routingFormSchema } from "@/features/routing-forms/schemas";
import { createForm, submitResponse } from "@/features/routing-forms/server/service";
import { workflowInputSchema } from "@/features/workflows/schemas";
import { saveWorkflowSteps } from "@/features/workflows/server/service";
import { createWorkflowRunHandler } from "@/jobs/workflow-run";
import { createCipher } from "@/lib/crypto/encryption";
import { renderEmail } from "@/lib/email/templates";
import type { EmailRequest } from "@/lib/jobs/queues";
import type { TeamActor } from "@/features/teams/server/access";
import { testDatabase } from "./helpers";
import { adminWorld, NOW } from "./team-fixtures";

/**
 * A routing form's workflow mail has no booking behind it. The person who filled in the form and a
 * fixed address get no button (they have no account here, and the app's home is not their page).
 * The form's owner gets one to the form's responses, only while they may still see them.
 */

const { db, close } = testDatabase();
afterAll(close);

const APP = "https://cal.example.com";
const who = (id: string): TeamActor => ({ id, role: id === "ada" ? "admin" : "user" });
const cipher = createCipher({ current: Buffer.alloc(32, 9).toString("base64") });
let teamId: string;

beforeEach(async () => {
  teamId = await adminWorld(db);
});

const routingForm = () =>
  routingFormSchema.parse({
    name: "Intake",
    fields: [{ key: "email", label: "Email", type: "email", required: true }],
    rules: [],
    fallback: { kind: "message", message: "Thanks" },
  });

/** Every mail of one submission to `owner`'s form (a team's when `team`), by address: its button and what a reader sees. */
async function mails(owner: string, team: string | null, before?: (formId: string) => Promise<unknown>) {
  const formId = await createForm(db, who(owner), team, routingForm());
  const steps = [
    { kind: "email", recipient: "attendees", subject: "Thanks", body: "Your answers: {answers}" },
    { kind: "email", recipient: "address", address: "desk@example.com", subject: "Lead", body: "New answers: {answers}" },
    { kind: "email", recipient: "host", subject: "Lead", body: "New answers: {answers}" },
  ];
  const input = workflowInputSchema.parse({ name: "On submit", trigger: "form_submitted", offsetMinutes: 0, enabled: true, steps });
  const saved = await saveWorkflowSteps(db, cipher, who(owner), { kind: "routing_form", id: formId }, null, input);
  const deps = { enqueueWorkflow: (async () => {}) as never, enqueueJob: (async () => {}) as never, enqueueDelivery: async () => {}, now: () => NOW };
  const { responseId } = await submitResponse(db, formId, { email: "lead@example.com" }, deps);
  await before?.(formId);
  const sent: EmailRequest[] = [];
  const handler = createWorkflowRunHandler({ db, appUrl: APP, cipher, now: () => NOW, enqueueEmail: async (e) => void sent.push(e), enqueueJob: (async () => {}) as never });
  for (const position of [0, 1, 2]) await handler([{ id: `job-${position}`, data: { workflowId: saved.id, position, responseId } }]);
  const out: Record<string, { bookingUrl?: string; responsesUrl?: string; text: string }> = {};
  for (const e of sent) {
    const props = e.props as { bookingUrl?: string; responsesUrl?: string };
    const { text } = await renderEmail({ template: e.template, props: e.props } as never);
    out[e.to] = { ...(props.bookingUrl && { bookingUrl: props.bookingUrl }), ...(props.responsesUrl && { responsesUrl: props.responsesUrl }), text };
  }
  return { formId, out };
}

describe("a routing form's workflow mail", () => {
  it("the person who filled in the form and a fixed address get no button: no link to the app's home in the mail's props or its text (the template test covers the HTML)", async () => {
    const { out } = await mails("bob", null);
    for (const to of ["lead@example.com", "desk@example.com"]) {
      expect(out[to]).toBeDefined();
      expect(out[to]!.bookingUrl).toBeUndefined();
      expect(out[to]!.responsesUrl).toBeUndefined();
      expect(out[to]!.text).not.toContain(APP);
      expect(out[to]!.text).not.toContain("View booking");
    }
  });

  it("the owner of a personal form gets a button to its responses", async () => {
    const { formId, out } = await mails("bob", null);
    expect(out["bob@example.com"]).toMatchObject({ responsesUrl: `${APP}/routing-forms/${formId}?tab=responses` });
    expect(out["bob@example.com"]!.bookingUrl).toBeUndefined();
    expect(out["bob@example.com"]!.text).toContain(`Responses ${APP}/routing-forms/${formId}?tab=responses`);
  });

  it("the owner of a team's form who still manages the team gets the team's responses page", async () => {
    const { formId, out } = await mails("bob", teamId);
    expect(out["bob@example.com"]).toMatchObject({ responsesUrl: `${APP}/teams/${teamId}/routing-forms/${formId}?tab=responses` });
  });

  it("an owner who no longer manages the team gets no button: they could not open the responses", async () => {
    const { out } = await mails("bob", teamId, () => db.update(membership).set({ isManager: false }).where(eq(membership.userId, "bob")));
    expect(out["bob@example.com"]).toBeDefined();
    expect(out["bob@example.com"]!.responsesUrl).toBeUndefined();
    expect(out["bob@example.com"]!.text).not.toContain(APP);
  });

  it("an owner who left the team gets no button either", async () => {
    const { out } = await mails("bob", teamId, () => db.delete(membership).where(eq(membership.userId, "bob")));
    expect(out["bob@example.com"]).toBeDefined();
    expect(out["bob@example.com"]!.responsesUrl).toBeUndefined();
  });

  it("an owner whose account is turned off gets no button", async () => {
    const { out } = await mails("bob", null, () => db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "bob")));
    expect(out["bob@example.com"]).toBeDefined();
    expect(out["bob@example.com"]!.responsesUrl).toBeUndefined();
    expect(out["bob@example.com"]!.text).not.toContain(APP);
  });
});
