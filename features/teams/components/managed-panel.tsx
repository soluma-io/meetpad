"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { LOCKABLE_FIELDS, type LockableField, type ManagedState, type SlugClashItem } from "../schemas";
import { PayloadForm } from "./payload-form";

type Member = { userId: string; name: string };

const LOCK_ORDER = Object.keys(LOCKABLE_FIELDS) as LockableField[];

const flip = <T,>(set: ReadonlySet<T>, value: T, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
};

/** Managed event type (TEAM-008): who gets a copy, and which fields they can't change. */
export function ManagedPanel({
  members,
  assignees,
  lockedFields,
  assignAll = false,
  filtered = false,
  action,
  inEditor,
}: {
  members: Member[];
  assignees: string[];
  lockedFields: LockableField[];
  /** Stored "every team member", set outside this screen: the list shows who has a copy and can't be changed here. */
  assignAll?: boolean;
  /** That "every team member" only counts members who match an attribute filter. */
  filtered?: boolean;
  action: (prev: ManagedState, formData: FormData) => Promise<ManagedState>;
  /** A section of the event type editor: its Save, at the foot, sends this too. */
  inEditor?: boolean;
}) {
  const t = useTranslations("teams");
  const [assigned, setAssigned] = useState(new Set(assignees));
  const [locked, setLocked] = useState(new Set(lockedFields));
  return (
    <section className="flex flex-col gap-3">
      {/* The heading and its intro as every editor section has them (Section in the editor's state). */}
      <div className="flex flex-col gap-1">
        <h2 className={inEditor ? "text-base font-semibold" : "font-medium"}>{t("managed.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("managed.intro")}</p>
      </div>
      {/* Only what the screen shows: the "every team member" setting, its filter and a stored take-over stay as they are. */}
      <PayloadForm<ManagedState>
        action={action}
        payload={{ assignees: [...assigned], lockedFields: [...locked] }}
        submitLabel={t("managed.save")}
        editorExtra={inEditor}
      >
        {(_errors, state) => (
          <div className="grid gap-4 sm:grid-cols-2">
            <Assignees
              state={state}
              members={members}
              assigned={assigned}
              assignAll={assignAll}
              filtered={filtered}
              onAssign={(userId, on) => setAssigned((s) => flip(s, userId, on))}
            />
            <FieldSet data-pick-list className="gap-2">
              <FieldLegend variant="label">{t("managed.locked")}</FieldLegend>
              {LOCK_ORDER.map((f) => (
                <Field key={f} orientation="horizontal">
                  <Checkbox
                    id={`lock-${f}`}
                    checked={locked.has(f)}
                    onCheckedChange={(v) => setLocked((s) => flip(s, f, v === true))}
                  />
                  <FieldLabel htmlFor={`lock-${f}`} className="font-normal">
                    {t(`lockable.${f}`)}
                  </FieldLabel>
                </Field>
              ))}
            </FieldSet>
          </div>
        )}
      </PayloadForm>
    </section>
  );
}

const clashMap = (clashes: SlugClashItem[] | undefined) => new Map((clashes ?? []).map((c) => [c.userId, c]));

/**
 * The assigned members. A member who already has an event type of their own on the template's address is named
 * beside their box, with the offer to take the address over: what happens to theirs, then a box to agree. Ticked,
 * it goes with the next save only (a `takeOverFor` field); the clashes and answers are forgotten once a save goes through.
 */
export function Assignees({
  state,
  members,
  assigned,
  assignAll,
  filtered,
  onAssign,
}: {
  state: ManagedState;
  members: Member[];
  assigned: ReadonlySet<string>;
  assignAll: boolean;
  filtered: boolean;
  onAssign: (userId: string, on: boolean) => void;
}) {
  const t = useTranslations("teams");
  // Every clash since the last save that went through: one agreed for in the last round stays on screen with its answer.
  const [seen, setSeen] = useState(state);
  const [clashes, setClashes] = useState(() => clashMap(state.clashes));
  const [agreed, setAgreed] = useState<ReadonlySet<string>>(new Set());
  if (seen !== state) {
    setSeen(state);
    if (state.status === "success") {
      // A save that went through names only whom it left out (every team member, one already on the address).
      setClashes(clashMap(state.clashes));
      setAgreed(new Set());
    } else if (state.clashes?.length) {
      setClashes(new Map([...clashes, ...clashMap(state.clashes)]));
    }
  }
  return (
    <FieldSet data-pick-list className="gap-2">
      <FieldLegend variant="label">{t("managed.assigned")}</FieldLegend>
      {assignAll && (
        <FieldDescription>{t(filtered ? "managed.assignAllFiltered" : "managed.assignAll")}</FieldDescription>
      )}
      {members.map((m) => {
        const clash = assignAll || assigned.has(m.userId) ? clashes.get(m.userId) : undefined;
        const box = `assign-${m.userId}`;
        return (
          <div key={m.userId} className="flex flex-col gap-2" data-clash={clash ? true : undefined}>
            <Field orientation="horizontal" data-invalid={clash ? true : undefined}>
              <Checkbox
                id={box}
                checked={assigned.has(m.userId)}
                disabled={assignAll}
                aria-invalid={clash ? true : undefined}
                aria-describedby={clash ? `${box}-clash` : undefined}
                onCheckedChange={(v) => onAssign(m.userId, v === true)}
              />
              <FieldLabel htmlFor={box} className="font-normal">
                {m.name}
              </FieldLabel>
            </Field>
            {clash && (
              <div className="ms-6 flex flex-col gap-2">
                <FieldError id={`${box}-clash`}>
                  {t(clash.newSlug === null ? "managed.clashManaged" : "managed.clash", {
                    name: m.name,
                    slug: clash.slug,
                  })}
                </FieldError>
                {clash.newSlug !== null && (
                  <Field orientation="horizontal" className="items-start">
                    <Checkbox
                      id={`takeover-${m.userId}`}
                      checked={agreed.has(m.userId)}
                      aria-describedby={`takeover-${m.userId}-hint`}
                      onCheckedChange={(v) => setAgreed((s) => flip(s, m.userId, v === true))}
                    />
                    <FieldContent>
                      <FieldLabel htmlFor={`takeover-${m.userId}`}>
                        {t("managed.takeOver", { slug: clash.slug })}
                      </FieldLabel>
                      <FieldDescription id={`takeover-${m.userId}-hint`}>
                        {t("managed.takeOverHint", { name: m.name, newSlug: clash.newSlug })}
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                )}
                {clash.newSlug !== null && agreed.has(m.userId) && (
                  <input type="hidden" name="takeOverFor" value={m.userId} />
                )}
              </div>
            )}
          </div>
        );
      })}
    </FieldSet>
  );
}
