"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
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
import type { AttributeFilter } from "@/db/schema/attributes";
import { AttributeFilterEditor, type FilterAttribute } from "@/features/attributes/components/attribute-filter-editor";
import { type AttributeCatalog, filterMatches, type MemberAttributes } from "@/features/attributes/match";
import { LOCKABLE_FIELDS, type LockableField, type ManagedState, type SlugClashItem } from "../schemas";
import { AssignAllSwitch } from "./assign-all-switch";
import { PayloadForm } from "./payload-form";

type Member = { userId: string; name: string };

const LOCK_ORDER = Object.keys(LOCKABLE_FIELDS) as LockableField[];

const flip = <T,>(set: ReadonlySet<T>, value: T, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
};

/** Values of one member, by attribute (what the filter reads); a member without values is absent. */
export type MemberValuesById = Record<string, Record<string, { optionIds: string[]; value: string | null }>>;

/** The attribute filter's own test (`filterMatches`, as the server runs it), on what the page was given. */
function matcher(attributes: FilterAttribute[], values: MemberValuesById) {
  const catalog: AttributeCatalog = new Map(attributes.map((a) => [a.id, { type: a.type, options: new Map(a.options.map((o) => [o.id, o.value])) }]));
  return (filter: AttributeFilter, userId: string) => {
    const member: MemberAttributes = new Map(Object.entries(values[userId] ?? {}).map(([id, v]) => [id, { ...v, weights: new Map() }]));
    return filterMatches(filter, member, catalog, {});
  };
}

/**
 * "Assign all team members" switched off: today's members stay ticked, and so do those it was about to give a copy
 * (not one in the way of the address), so nobody loses a copy by that click alone.
 */
export function tickedWhenSwitchedOff(copies: readonly string[], target: ReadonlySet<string>, clashes: readonly SlugClashItem[]): Set<string> {
  const blocked = new Set(clashes.map((c) => c.userId));
  return new Set([...copies, ...[...target].filter((u) => !blocked.has(u))]);
}

/** Managed event type (TEAM-008): who gets a copy, and which fields they can't change. */
export function ManagedPanel({
  members,
  assignees,
  lockedFields,
  assignAll: storedAssignAll = false,
  filter: storedFilter = null,
  copies = [],
  clashes = [],
  attributes = [],
  memberValues = {},
  action,
  inEditor,
}: {
  members: Member[];
  assignees: string[];
  lockedFields: LockableField[];
  /** "Assign all team members": every member gets a copy, including people who join later. */
  assignAll?: boolean;
  /** Only members whose attributes match get a copy (with "Assign all team members" only). */
  filter?: AttributeFilter | null;
  /** The members who have a copy now. */
  copies?: string[];
  /** Each member without a copy who already uses the template's address (see `managedAssignment`). */
  clashes?: SlugClashItem[];
  /** The team's attributes and the members' values, for the filter. */
  attributes?: FilterAttribute[];
  memberValues?: MemberValuesById;
  action: (prev: ManagedState, formData: FormData) => Promise<ManagedState>;
  /** A section of the event type editor: its Save, at the foot, sends this too. */
  inEditor?: boolean;
}) {
  const t = useTranslations("teams");
  const [assigned, setAssigned] = useState(new Set(assignees));
  const [locked, setLocked] = useState(new Set(lockedFields));
  const [assignAll, setAssignAll] = useState(storedAssignAll);
  const [filter, setFilter] = useState<AttributeFilter | null>(storedFilter);
  // The counts under the list are not zero: Save has work to do even when nothing in the payload changed.
  const [owed, setOwed] = useState(false);
  const matches = matcher(attributes, memberValues);
  const filtered = assignAll && filter !== null;
  // Who a save gives a copy (or keeps theirs): everyone, those the filter lets through, or the ticked boxes.
  const target = new Set(
    members.filter((m) => (assignAll ? !filter || matches(filter, m.userId) : assigned.has(m.userId))).map((m) => m.userId),
  );
  const switchAssignAll = (on: boolean) => {
    // Stored off, the boxes were left as they were while it was on; stored on, they start from what it gives.
    if (!on && storedAssignAll) setAssigned(tickedWhenSwitchedOff(copies, target, clashes));
    setAssignAll(on);
  };
  return (
    <section className="flex flex-col gap-3">
      {/* The heading and its intro as every editor section has them (Section in the editor's state). */}
      <div className="flex flex-col gap-1">
        <h2 className={inEditor ? "text-base font-semibold" : "font-medium"}>{t("managed.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("managed.intro")}</p>
      </div>
      {/* A stored take-over of addresses isn't shown, so it isn't sent: it stays as it is. */}
      <PayloadForm<ManagedState>
        action={action}
        payload={{ assignees: [...assigned], lockedFields: [...locked], assignAll, assigneeFilter: assignAll ? filter : null }}
        submitLabel={t("managed.save")}
        editorExtra={inEditor}
        owed={owed}
      >
        {(errors, state) => (
          <>
            <AssignAllSwitch
              checked={assignAll}
              onCheckedChange={switchAssignAll}
              hint={t(filtered ? "managed.assignAllFiltered" : "managed.assignAll")}
            >
              {/* A stored filter on attributes since deleted still applies: it stays in sight, to be removed. */}
              {(attributes.length > 0 || filter !== null) && (
                <FieldSet className="gap-2">
                  <FieldLegend variant="label">{t("managed.filter")}</FieldLegend>
                  <FieldDescription>{t("managed.filterHint")}</FieldDescription>
                  <AttributeFilterEditor
                    id="assignee-filter"
                    attributes={attributes}
                    value={filter}
                    onChange={setFilter}
                    error={Object.entries(errors).find(([key]) => key.startsWith("assigneeFilter"))?.[1]}
                  />
                </FieldSet>
              )}
            </AssignAllSwitch>
            <div className="grid gap-4 sm:grid-cols-2">
              <Assignees
                state={state}
                members={members}
                assigned={assigned}
                assignAll={assignAll}
                target={target}
                copies={copies}
                known={clashes}
                onAssign={(userId, on) => setAssigned((s) => flip(s, userId, on))}
                onOwed={setOwed}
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
          </>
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
 * The page names such members before any save (`known`); a save names any it met meanwhile. Under the list: how many
 * members the next save gives a copy, and how many it takes one from.
 */
export function Assignees({
  state,
  members,
  assigned,
  assignAll,
  target,
  copies,
  known,
  onAssign,
  onOwed,
}: {
  state: ManagedState;
  members: Member[];
  assigned: ReadonlySet<string>;
  assignAll: boolean;
  /** Who the save gives a copy or lets keep theirs (see ManagedPanel). */
  target: ReadonlySet<string>;
  copies: readonly string[];
  known: readonly SlugClashItem[];
  onAssign: (userId: string, on: boolean) => void;
  /** Told whether the next save gives or takes a copy (the counts aren't zero). */
  onOwed?: (owed: boolean) => void;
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
  const have = new Set(copies);
  const knownById = clashMap([...known]);
  const clashOf = (userId: string) => (target.has(userId) && !have.has(userId) ? (clashes.get(userId) ?? knownById.get(userId)) : undefined);
  // A member in the way gets their copy only once the take-over is agreed (and never another team's copy).
  const clears = (userId: string) => {
    const clash = clashOf(userId);
    return !clash || (clash.newSlug !== null && agreed.has(userId));
  };
  const gets = [...target].filter((u) => !have.has(u) && clears(u)).length;
  const loses = copies.filter((u) => !target.has(u)).length;
  const owed = gets > 0 || loses > 0;
  useEffect(() => onOwed?.(owed), [onOwed, owed]);
  return (
    <FieldSet data-pick-list className="gap-2">
      <FieldLegend variant="label">{t("managed.assigned")}</FieldLegend>
      {members.map((m) => {
        const clash = clashOf(m.userId);
        const box = `assign-${m.userId}`;
        // With every team member, the box shows what a save leaves them with; it is changed by the switch and filter.
        const checked = assignAll ? target.has(m.userId) && (have.has(m.userId) || clears(m.userId)) : assigned.has(m.userId);
        return (
          <div key={m.userId} className="flex flex-col gap-2" data-clash={clash ? true : undefined}>
            <Field orientation="horizontal" data-invalid={clash ? true : undefined}>
              <Checkbox
                id={box}
                checked={checked}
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
      {(gets > 0 || loses > 0) && (
        <div role="status" className="flex flex-col gap-1 text-sm text-muted-foreground" data-assignment-change>
          {gets > 0 && <p>{t("managed.willGet", { count: gets })}</p>}
          {loses > 0 && <p>{t("managed.willLose", { count: loses })}</p>}
        </div>
      )}
    </FieldSet>
  );
}
