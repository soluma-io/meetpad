"use client";

import { useTranslations } from "next-intl";
import { useActionState, useMemo, useRef, useState } from "react";
import { FormField } from "@/components/form-field";
import { useLeaveGuard } from "@/components/shell/leave-guard";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { RoutingAction } from "@/db/schema/routing";
import { type ActionState, idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import { sameBuilder } from "../paths";
import type { RoutingFormInput } from "../schemas";
import type { EventTypeOption } from "../server/service";
import { FieldsEditor } from "./fields-editor";
import { RulesEditor } from "./rules-editor";

export type OwnerOption = { key: string; label: string };
type Props = {
  initial: RoutingFormInput;
  /** New forms choose an owner ("personal" or a team id); existing forms keep theirs. */
  owners?: OwnerOption[];
  ownerKey: string;
  eventTypesByOwner: Record<string, EventTypeOption[]>;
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

const resetEventTypes = (action: RoutingAction): RoutingAction =>
  action.kind === "event_type" ? { kind: "event_type", eventTypeId: "" } : action;

/** Routing form builder (RTE-001…003): questions, ordered rules and the mandatory fallback. */
export function RoutingFormBuilder({ initial, owners, ownerKey: initialOwner, eventTypesByOwner, action, view }: Props) {
  const t = useTranslations("routingForms.builder");
  const serverText = useServerText();
  const [form, setForm] = useState(initial);
  const [ownerKey, setOwnerKey] = useState(initialOwner);
  // What was last saved (or loaded): while the form differs, leaving the page asks first. The page's
  // footer is drawn by the server, so the form holds the page itself. Questions and Rules are this one
  // form (it stays mounted between them), so moving between those tabs keeps what is typed.
  // A new form's owner is part of what is typed.
  const [saved, setSaved] = useState(() => JSON.stringify([clean(initial), initialOwner]));
  const sent = useRef(saved);
  const [state, formAction, pending] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await action(prev, formData);
    if (result.status === "success") setSaved(sent.current);
    return result;
  }, idle);
  const snapshot = JSON.stringify([clean(form), ownerKey]);
  useLeaveGuard(snapshot !== saved, view === "all" ? undefined : sameBuilder);
  const eventTypes = useMemo(() => eventTypesByOwner[ownerKey] ?? [], [eventTypesByOwner, ownerKey]);
  // Server errors come back nested under `form.` on create.
  const errors = Object.fromEntries(
    Object.entries(state.fieldErrors ?? {}).map(([k, v]) => [k.replace(/^form\./, ""), serverText(v)]),
  );
  const set = (patch: Partial<RoutingFormInput>) => setForm((f) => ({ ...f, ...patch }));
  // Accepting responses is changed from the top bar's ⋮ and saved at once; the page passes its current value.
  const current = { ...clean(form), disabled: initial.disabled };
  const payload = owners ? { teamId: ownerKey === "personal" ? null : ownerKey, form: current } : current;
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
          {/* Name shares its line with Owner on a new form; alone, it takes the line like Description. */}
          <FormField label={t("name")} htmlFor="rf-name" error={errors.name} className={owners ? undefined : "medium:col-span-2"}>
            <Input id="rf-name" value={form.name} required maxLength={100} onChange={(e) => set({ name: e.target.value })} />
          </FormField>
          {owners && (
            <FormField label={t("owner")} htmlFor="rf-owner" hint={t("ownerHint")}>
              <Select
                value={ownerKey}
                onValueChange={(v) => {
                  setOwnerKey(v);
                  setForm((f) => ({
                    ...f,
                    fallback: resetEventTypes(f.fallback),
                    rules: f.rules.map((r) => ({ ...r, action: resetEventTypes(r.action) })),
                  }));
                }}
              >
                <SelectTrigger id="rf-owner" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {owners.map((o) => (
                    <SelectItem key={o.key} value={o.key}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
          )}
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
