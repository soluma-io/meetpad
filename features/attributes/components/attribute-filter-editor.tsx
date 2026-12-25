"use client";

import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AttributeCondition, AttributeFilter } from "@/db/schema/attributes";
import type { AttributeType } from "../match";

/** A team attribute as the filter offers it. */
export type FilterAttribute = { id: string; name: string; type: AttributeType; options: { id: string; value: string }[] };

type Operator = AttributeCondition["operator"];

/** What each kind of attribute can be compared by (the ones `conditionHolds` answers). */
const OPERATORS: Record<AttributeType, Operator[]> = {
  single_select: ["in", "not_in"],
  multi_select: ["in", "not_in"],
  text: ["equals", "not_equals", "contains"],
  number: ["equals", "not_equals", "gt", "lt"],
};

const isSelect = (type: AttributeType | undefined) => type === "single_select" || type === "multi_select";

function blank(attribute: FilterAttribute | undefined): AttributeCondition {
  return {
    attributeId: attribute?.id ?? "",
    operator: OPERATORS[attribute?.type ?? "text"][0],
    value: isSelect(attribute?.type) ? { kind: "options", optionIds: [] } : { kind: "text", value: "" },
  };
}

/**
 * Conditions on members' attributes (TEAM-023), all or any of them, as a routing rule's conditions are worded: the
 * same "When", "Add condition" and comparisons. No condition is no filter (`null`). A condition on an attribute that
 * was deleted since says so, with its Remove condition (it still applies: see `conditionHolds`); with no attribute
 * left there is nothing to add a condition on.
 */
export function AttributeFilterEditor({
  id,
  attributes,
  value,
  onChange,
  error,
}: {
  id: string;
  attributes: FilterAttribute[];
  value: AttributeFilter | null;
  onChange: (next: AttributeFilter | null) => void;
  error?: string;
}) {
  const t = useTranslations("routingForms");
  const conditions = value?.conditions ?? [];
  const set = (next: AttributeCondition[]) => onChange(next.length ? { match: value?.match ?? "all", conditions: next } : null);
  return (
    <div className="flex flex-col gap-2">
      {conditions.length > 1 && (
        <FormField label={t("rules.when")} htmlFor={`${id}-match`}>
          <Select value={value?.match ?? "all"} onValueChange={(match) => onChange({ match: match as AttributeFilter["match"], conditions })}>
            <SelectTrigger id={`${id}-match`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("rules.matchAll")}</SelectItem>
              <SelectItem value="any">{t("rules.matchAny")}</SelectItem>
            </SelectContent>
          </Select>
        </FormField>
      )}
      {conditions.map((c, i) => (
        <ConditionRow
          key={i}
          id={`${id}-c${i}`}
          condition={c}
          attributes={attributes}
          onChange={(next) => set(conditions.map((x, k) => (k === i ? next : x)))}
          onRemove={() => set(conditions.filter((_, k) => k !== i))}
        />
      ))}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {attributes.length > 0 && conditions.length < 10 && (
        <Button type="button" variant="outline" className="self-start" onClick={() => set([...conditions, blank(attributes[0])])}>
          <Plus aria-hidden />
          {t("rules.addCondition")}
        </Button>
      )}
    </div>
  );
}

function ConditionRow({
  id,
  condition,
  attributes,
  onChange,
  onRemove,
}: {
  id: string;
  condition: AttributeCondition;
  attributes: FilterAttribute[];
  onChange: (next: AttributeCondition) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("routingForms");
  const ta = useTranslations("attributes");
  const attribute = attributes.find((a) => a.id === condition.attributeId);
  // Named, but no longer among the team's attributes (a fresh row has no attribute yet).
  const deleted = !attribute && condition.attributeId !== "";
  const operators = attribute ? OPERATORS[attribute.type] : [condition.operator];
  const label = (op: Operator) =>
    ({
      in: t("server.opIn"),
      not_in: ta("filter.notIn"),
      equals: t("server.opEquals"),
      not_equals: t("server.opNotEquals"),
      contains: t("server.opContains"),
      gt: t("server.opGt"),
      lt: t("server.opLt"),
    })[op];
  const picked = condition.value.kind === "options" ? new Set(condition.value.optionIds) : new Set<string>();
  const text = condition.value.kind === "text" ? condition.value.value : "";
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2 rounded-md border border-border p-2">
      <FormField label={ta("filter.attribute")} htmlFor={`${id}-attribute`}>
        <Select
          value={attribute ? condition.attributeId : undefined}
          onValueChange={(next) => onChange(blank(attributes.find((a) => a.id === next)))}
        >
          <SelectTrigger
            id={`${id}-attribute`}
            className="w-full"
            aria-invalid={deleted || undefined}
            aria-describedby={deleted ? `${id}-deleted` : undefined}
          >
            <SelectValue placeholder={t("rules.choose")} />
          </SelectTrigger>
          <SelectContent>
            {attributes.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FormField>
      <FormField label={t("rules.condition")} htmlFor={`${id}-op`}>
        <Select value={condition.operator} onValueChange={(op) => onChange({ ...condition, operator: op as Operator })}>
          <SelectTrigger id={`${id}-op`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {operators.map((op) => (
              <SelectItem key={op} value={op}>
                {label(op)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FormField>
      {/* A condition on a deleted attribute has its Remove condition in words, under what happened (the icon's room
          kept, so the selects line up with the other rows'). */}
      {deleted ? (
        <span aria-hidden className="size-7" />
      ) : (
        <Button type="button" variant="ghost" size="icon-bar" className="mt-6" aria-label={t("rules.removeCondition")} onClick={onRemove}>
          <Trash2 aria-hidden />
        </Button>
      )}
      {deleted && (
        <div className="col-span-3 flex flex-col items-start gap-2">
          <FieldError id={`${id}-deleted`}>{ta(attributes.length > 0 ? "filter.deletedPickAnother" : "filter.deleted")}</FieldError>
          <Button type="button" variant="outline" onClick={onRemove}>
            <Trash2 aria-hidden />
            {t("rules.removeCondition")}
          </Button>
        </div>
      )}
      {attribute && (
        <div className="col-span-3">
          {isSelect(attribute.type) ? (
            <FieldSet data-pick-list className="gap-2">
              <FieldLegend variant="label">{ta("sheet.options")}</FieldLegend>
              {attribute.options.map((o) => (
                <Field key={o.id} orientation="horizontal">
                  <Checkbox
                    id={`${id}-o-${o.id}`}
                    checked={picked.has(o.id)}
                    onCheckedChange={(on) => {
                      const next = new Set(picked);
                      if (on === true) next.add(o.id);
                      else next.delete(o.id);
                      onChange({ ...condition, value: { kind: "options", optionIds: attribute.options.map((x) => x.id).filter((x) => next.has(x)) } });
                    }}
                  />
                  <FieldLabel htmlFor={`${id}-o-${o.id}`} className="font-normal">
                    {o.value}
                  </FieldLabel>
                </Field>
              ))}
            </FieldSet>
          ) : (
            <FormField label={t("rules.value")} htmlFor={`${id}-value`}>
              <Input
                id={`${id}-value`}
                type={attribute.type === "number" ? "number" : "text"}
                step={attribute.type === "number" ? "any" : undefined}
                maxLength={200}
                value={text}
                onChange={(e) => onChange({ ...condition, value: { kind: "text", value: e.target.value } })}
              />
            </FormField>
          )}
        </div>
      )}
    </div>
  );
}
