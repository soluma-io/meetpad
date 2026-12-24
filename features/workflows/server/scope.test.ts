import { describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { allowsTrigger, WORKFLOW_TRIGGERS, workflowInputSchema } from "../schemas";
import { saveWorkflowSteps, WorkflowError } from "./service";

/** Past the scope rule the save reads the database; this one answers with a marker instead. */
const PAST_THE_RULE = new Error("past the scope rule");
const db = new Proxy({}, { get: () => () => { throw PAST_THE_RULE; } }) as unknown as Database;

const input = (trigger: (typeof WORKFLOW_TRIGGERS)[number]) =>
  workflowInputSchema.parse({ name: "W", trigger, offsetMinutes: 60, enabled: true, steps: [{ kind: "email", recipient: "host", subject: "S", body: "B" }] });

describe("the triggers a scope's save accepts are the ones the editor offers", () => {
  for (const kind of ["event_type", "team", "routing_form"] as const)
    it.each(WORKFLOW_TRIGGERS)(`${kind}: %s`, async (trigger) => {
      const error = await saveWorkflowSteps(db, undefined, { id: "u1", role: "user" }, { kind, id: "x" }, null, input(trigger)).catch((e: unknown) => e);
      if (allowsTrigger(kind, trigger)) expect(error).toBe(PAST_THE_RULE);
      else expect(error).toEqual(new WorkflowError("INVALID_SCOPE"));
    });
});
