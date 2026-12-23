"use client";

import { useTranslations } from "next-intl";
import { useActionState, useRef, useState } from "react";
import { FormField } from "@/components/form-field";
import { useLeaveGuard } from "@/components/shell/leave-guard";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { type ActionState, idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import { sameBuilder } from "../paths";
import type { RoutingFormInput } from "../schemas";
import type { EventTypeOption } from "../server/service";
import { FieldsEditor } from "./fields-editor";
import { RulesEditor } from "./rules-editor";

type Props = {
  initial: RoutingFormInput;
  /** The event types its rules may send people to: those of the form's owner, bound by where it is made. */
  eventTypes: EventTypeOption[];
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  /** Which part to show: the name and questions, the rules and fallback, or everything (a new form). */
  view: "all" | "questions" | "rules";
};

/** The DOM id of the form: the page footer's Save submits it from outside. */
export const ROUTING_FORM_ID = "routing-form";

const nonBlank = (v: string) => v.trim() !== "";

/** Drops the blank lines the textareas keep while typing. */
const clean = (form: RoutingFormInput): RoutingFormInput => ({
  ...form,
  fields: form.fields.map((f) => ({ ...f, options: f.options.filter(nonBlank) })),
  rules: form.rules.map((r) => ({
    ...r,
    conditions: r.conditions.map((c) => ({ ...c, value: c.value.filter(nonBlank) })),
  })),
});

/** Routing form builder (RTE-001…003): questions, ordered rules and the mandatory fallback. */
export function RoutingFormBuilder({ initial, eventTypes, action, view }: Props) {
  const t = useTranslations("routingForms.builder");
  const serverText = useServerText();
  const [form, setForm] = useState(initial);
  // What was last saved (or loaded): while the form differs, leaving the page asks first. The page's
  // footer is drawn by the server, so the form holds the page itself. Questions and Rules are this one
  // form (it stays mounted between them), so moving between those tabs keeps what is typed.
  const [saved, setSaved] = useState(() => JSON.stringify(clean(initial)));
  const sent = useRef(saved);
  const [state, formAction, pending] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await action(prev, formData);
    if (result.status === "success") setSaved(sent.current);
    return result;
  }, idle);
  const snapshot = JSON.stringify(clean(form));
  useLeaveGuard(snapshot !== saved, view === "all" ? undefined : sameBuilder);
  const errors = Object.fromEntries(Object.entries(state.fieldErrors ?? {}).map(([k, v]) => [k, serverText(v)]));
  const set = (patch: Partial<RoutingFormInput>) => setForm((f) => ({ ...f, ...patch }));
  // Accepting responses is changed from the top bar's ⋮ and saved at once; the page passes its current value.
  const payload = { ...clean(form), disabled: initial.disabled };
  const submit = submitWithoutReset(formAction);

  return (
    <form
      id={ROUTING_FORM_ID}
      action={formAction}
      onSubmit={(e) => {
        if (pending) return e.preventDefault();
        sent.current = snapshot;
        submit(e);
      }}
      // The page's form column is its width; the builder sets none of its own.
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="payload" value={JSON.stringify(payload)} />
      {state.status === "error" && state.message && (
        <Alert variant="destructive">
          <AlertDescription>{serverText(state.message)}</AlertDescription>
        </Alert>
      )}
      {state.status === "success" && state.message && (
        <Alert variant="success">
          <AlertDescription>{serverText(state.message)}</AlertDescription>
        </Alert>
      )}

      {view !== "rules" && (
        <section className="grid gap-3 medium:grid-cols-2" aria-label={t("form")}>
          <FormField label={t("name")} htmlFor="rf-name" error={errors.name} className="medium:col-span-2">
            <Input id="rf-name" value={form.name} required maxLength={100} onChange={(e) => set({ name: e.target.value })} />
          </FormField>
          <FormField label={t("description")} htmlFor="rf-description" error={errors.description} className="medium:col-span-2">
            <Input
              id="rf-description"
              value={form.description ?? ""}
              maxLength={500}
              onChange={(e) => set({ description: e.target.value })}
            />
          </FormField>
        </section>
      )}

      {view !== "rules" && <FieldsEditor fields={form.fields} onChange={(fields) => set({ fields })} errors={errors} />}
      {view !== "questions" && (
        <RulesEditor
          rules={form.rules}
          fallback={form.fallback}
          fields={form.fields}
          eventTypes={eventTypes}
          onChange={(rules) => set({ rules })}
          onFallbackChange={(fallback) => set({ fallback })}
          errors={errors}
        />
      )}
    </form>
  );
}
