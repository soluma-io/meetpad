import type { MemberValues } from "../schemas";

/**
 * What the attribute forms and the member values sheet edit, as plain data: the forms keep a draft,
 * check it before sending (the same limits as the server's schemas), and turn it into the payload
 * the actions take. Pure, so the tests read the same rules as the sheets.
 */

export const ATTRIBUTE_TYPES = ["text", "number", "single_select", "multi_select"] as const;
export type AttributeType = (typeof ATTRIBUTE_TYPES)[number];

/** An attribute as the client sees it: no dates, nothing the forms do not show. */
export type AttributeDef = {
  id: string;
  name: string;
  slug: string;
  type: AttributeType;
  options: { id: string; value: string }[];
};

export const isSelectType = (type: AttributeType) => type === "single_select" || type === "multi_select";

export const toDef = (a: AttributeDef): AttributeDef => ({
  id: a.id,
  name: a.name,
  slug: a.slug,
  type: a.type,
  options: a.options.map((o) => ({ id: o.id, value: o.value })),
});

// ------------------------------------------------------------------ an attribute's definition

export const NAME_MAX = 60;
export const KEY_MAX = 40;
export const OPTION_MAX = 100;
export const OPTIONS_MAX = 100;
const KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** A key from a name: "Région EMEA" gives "region_emea"; it starts with a letter and has at most 40 characters. */
export function keyFrom(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!base) return "";
  return (/^[a-z]/.test(base) ? base : `a_${base}`).slice(0, KEY_MAX).replace(/_+$/, "");
}

/** One option row: `key` is the row's own, `id` the stored option's (kept so members keep their values). */
export type OptionDraft = { key: string; id?: string; value: string };
export type AttributeDraft = { name: string; slug: string; type: AttributeType; options: OptionDraft[] };

export function draftOf(attribute: AttributeDef | null): AttributeDraft {
  if (!attribute) return { name: "", slug: "", type: "text", options: [] };
  return {
    name: attribute.name,
    slug: attribute.slug,
    type: attribute.type,
    options: attribute.options.map((o) => ({ key: o.id, id: o.id, value: o.value })),
  };
}

/** The keys of `attributes.sheet.errors`, by field (`options.<i>` for one option row). */
export type DraftErrorKey = "nameRequired" | "nameTooLong" | "keyFormat" | "optionsRequired" | "optionsTooMany" | "optionEmpty" | "optionTooLong" | "optionReserved" | "optionTwice";

export function checkDraft(draft: AttributeDraft): Record<string, DraftErrorKey> {
  const errors: Record<string, DraftErrorKey> = {};
  const name = draft.name.trim();
  if (!name) errors.name = "nameRequired";
  else if (name.length > NAME_MAX) errors.name = "nameTooLong";
  if (!KEY.test(draft.slug)) errors.slug = "keyFormat";
  if (isSelectType(draft.type)) {
    if (draft.options.length === 0) errors.options = "optionsRequired";
    else if (draft.options.length > OPTIONS_MAX) errors.options = "optionsTooMany";
    const seen = new Set<string>();
    draft.options.forEach((o, i) => {
      const value = o.value.trim();
      const field = `options.${i}`;
      if (!value) errors[field] = "optionEmpty";
      else if (value.length > OPTION_MAX) errors[field] = "optionTooLong";
      else if (/[|*]/.test(value)) errors[field] = "optionReserved";
      else if (seen.has(value.toLowerCase())) errors[field] = "optionTwice";
      seen.add(value.toLowerCase());
    });
  }
  return errors;
}

/** What `saveAttributeAction` takes. Options go only with a select type; the rows stay in the draft if the type changes back. */
export function draftPayload(draft: AttributeDraft) {
  return {
    name: draft.name.trim(),
    slug: draft.slug,
    type: draft.type,
    options: isSelectType(draft.type) ? draft.options.map((o) => ({ ...(o.id ? { id: o.id } : {}), value: o.value.trim() })) : [],
  };
}

/** A server field error's path in the draft's terms: `options.2.value` is the option row `options.2`. */
export const draftField = (path: string) => path.replace(/^options\.(\d+)\.value$/, "options.$1");

// ------------------------------------------------------------------ a member's values

export const WEIGHT_MIN = 1;
export const WEIGHT_MAX = 1000;
export const VALUE_MAX = 200;

/** A member's values per attribute: text for text and number, the picked options with their weights for selects. */
export type MemberDraft = Record<string, { text: string; picked: Record<string, string> }>;

export function memberDraftOf(attributes: readonly AttributeDef[], values: MemberValues): MemberDraft {
  const draft: MemberDraft = {};
  for (const a of attributes) {
    const mine = values.filter((v) => v.attributeId === a.id);
    const picked: Record<string, string> = {};
    for (const v of mine) if (v.optionId && a.options.some((o) => o.id === v.optionId)) picked[v.optionId] = v.weight === null ? "" : String(v.weight);
    draft[a.id] = { text: isSelectType(a.type) ? "" : (mine.find((v) => v.value !== null)?.value ?? ""), picked };
  }
  return draft;
}

export type MemberErrorKey = "notANumber" | "valueTooLong" | "weightRange";

/** Errors by field: `<attributeId>` for a value, `<attributeId>.<optionId>` for a weight. */
export function checkMemberDraft(attributes: readonly AttributeDef[], draft: MemberDraft): Record<string, MemberErrorKey> {
  const errors: Record<string, MemberErrorKey> = {};
  for (const a of attributes) {
    const entry = draft[a.id];
    if (!entry) continue;
    if (isSelectType(a.type)) {
      for (const [optionId, weight] of Object.entries(entry.picked)) {
        const text = weight.trim();
        if (text === "") continue;
        const n = Number(text);
        if (!/^\d+$/.test(text) || n < WEIGHT_MIN || n > WEIGHT_MAX) errors[`${a.id}.${optionId}`] = "weightRange";
      }
    } else {
      const text = entry.text.trim();
      if (text.length > VALUE_MAX) errors[a.id] = "valueTooLong";
      else if (a.type === "number" && text !== "" && !Number.isFinite(Number(text))) errors[a.id] = "notANumber";
    }
  }
  return errors;
}

/** What `setMemberAttributesAction` takes: every value the member keeps (an empty field has none). */
export function memberPayload(attributes: readonly AttributeDef[], draft: MemberDraft): MemberValues {
  const out: MemberValues = [];
  for (const a of attributes) {
    const entry = draft[a.id];
    if (!entry) continue;
    if (isSelectType(a.type)) {
      for (const o of a.options) {
        const weight = entry.picked[o.id];
        if (weight === undefined) continue;
        out.push({ attributeId: a.id, optionId: o.id, value: null, weight: weight.trim() === "" ? null : Number(weight.trim()) });
      }
    } else {
      const text = entry.text.trim();
      if (text !== "") out.push({ attributeId: a.id, optionId: null, value: text, weight: null });
    }
  }
  return out;
}

/** A member's values for a table cell: one entry per attribute that has any, options in the attribute's order. */
export function memberSummary(attributes: readonly AttributeDef[], values: MemberValues): { attributeId: string; name: string; text: string }[] {
  return attributes.flatMap((a) => {
    const mine = values.filter((v) => v.attributeId === a.id);
    const text = isSelectType(a.type)
      ? a.options.filter((o) => mine.some((v) => v.optionId === o.id)).map((o) => o.value).join(", ")
      : (mine.find((v) => v.value !== null)?.value ?? "");
    return text ? [{ attributeId: a.id, name: a.name, text }] : [];
  });
}
