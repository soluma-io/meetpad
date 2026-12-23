"use client";

import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { FormField } from "@/components/form-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useServerText } from "@/lib/i18n/server-text-client";
import type { LockProps } from "../editor/managed";
import { type Question, QUESTION_HAS_OPTIONS, QUESTION_LABELS, QUESTION_TYPES, type QuestionType } from "../schemas";

type Props = {
  questions: Question[];
  onChange: (next: Question[]) => void;
  errors: Partial<Record<string, string>>;
  /** Every control off, when the team's template sets the questions. */
  lock?: LockProps;
};

const keyFrom = (label: string, taken: Set<string>) => {
  const base =
    label
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^[^a-z]+/, "")
      .slice(0, 30) || "question";
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
};

/** Booking questions builder (EVT-009). Name and email are always asked and not listed here. */
export function QuestionsEditor({ questions, onChange, errors, lock }: Props) {
  const [newType, setNewType] = useState<QuestionType>("short_text");
  const t = useTranslations("eventTypes.questions");
  const st = useServerText();
  const update = (i: number, patch: Partial<Question>) => onChange(questions.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const move = (i: number, delta: number) => {
    const j = i + delta;
    if (j < 0 || j >= questions.length) return;
    const next = [...questions];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-3 py-3">
      <p className="text-sm text-muted-foreground">{t.rich("intro", { code: (chunks) => <code className="whitespace-nowrap">{chunks}</code> })}</p>
      {errors.questions && (
        <Alert variant="destructive" data-invalid>
          <AlertDescription>{st(errors.questions)}</AlertDescription>
        </Alert>
      )}
      {questions.length > 0 && (
        <ol className="flex flex-col gap-3">
          {questions.map((q, i) => (
            <li key={i} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{st(QUESTION_LABELS[q.type])}</span>
                <div className="flex gap-1">
                  <Button type="button" variant="ghost" size="icon" aria-label={t("moveUp", { label: q.label || t("fallback") })} disabled={i === 0} onClick={() => move(i, -1)} {...lock}>
                    <ArrowUp className="size-4" aria-hidden />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={t("moveDown", { label: q.label || t("fallback") })} disabled={i === questions.length - 1} onClick={() => move(i, 1)} {...lock}>
                    <ArrowDown className="size-4" aria-hidden />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={t("remove", { label: q.label || t("fallback") })} onClick={() => onChange(questions.filter((_, j) => j !== i))} {...lock}>
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label={t("question")} htmlFor={`q-label-${i}`} error={st(errors[`questions.${i}.label`])}>
                  <Input id={`q-label-${i}`} value={q.label} maxLength={200} onChange={(e) => update(i, { label: e.target.value })} {...lock} />
                </FormField>
                <FormField label={t("identifier")} htmlFor={`q-key-${i}`} error={st(errors[`questions.${i}.key`])} hint={t("identifierHint")}>
                  <Input id={`q-key-${i}`} value={q.key} maxLength={40} onChange={(e) => update(i, { key: e.target.value.toLowerCase() })} {...lock} />
                </FormField>
                {QUESTION_HAS_OPTIONS.has(q.type) ? (
                  <div className="sm:col-span-2">
                    <FormField label={t("options")} htmlFor={`q-options-${i}`} error={st(errors[`questions.${i}.options`])}>
                      <Textarea
                        id={`q-options-${i}`}
                        className="min-h-20"
                        value={q.options.join("\n")}
                        onChange={(e) => update(i, { options: e.target.value.split("\n").map((o) => o.trimStart()).slice(0, 30) })}
                        {...lock}
                      />
                    </FormField>
                  </div>
                ) : (
                  q.type !== "boolean" && (
                    <FormField label={t("placeholder")} htmlFor={`q-placeholder-${i}`}>
                      <Input id={`q-placeholder-${i}`} value={q.placeholder ?? ""} maxLength={200} onChange={(e) => update(i, { placeholder: e.target.value || null })} {...lock} />
                    </FormField>
                  )
                )}
              </div>
              <div className="flex flex-wrap gap-4">
                <Field orientation="horizontal" className="w-auto" data-disabled={q.hidden || undefined}>
                  <Switch id={`q-required-${i}`} checked={q.required} disabled={q.hidden} onCheckedChange={(required) => update(i, { required })} {...lock} />
                  <FieldLabel htmlFor={`q-required-${i}`} className="font-normal">
                    {t("required")}
                  </FieldLabel>
                </Field>
                <Field orientation="horizontal" className="w-auto">
                  <Switch
                    id={`q-hidden-${i}`}
                    checked={q.hidden}
                    onCheckedChange={(hidden) => update(i, { hidden, required: hidden ? false : q.required })}
                    {...lock}
                  />
                  <FieldLabel htmlFor={`q-hidden-${i}`} className="font-normal">
                    {t("hidden")}
                  </FieldLabel>
                </Field>
              </div>
              {errors[`questions.${i}.required`] && <p className="text-sm text-destructive">{st(errors[`questions.${i}.required`])}</p>}
            </li>
          ))}
        </ol>
      )}
      {questions.length < 30 && (
        <div className="flex items-end gap-2">
          <FormField label={t("add")} htmlFor="newQuestionType">
            <Select value={newType} onValueChange={(value) => setNewType(value as QuestionType)}>
              <SelectTrigger id="newQuestionType" className="w-64" {...lock}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {QUESTION_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    {st(QUESTION_LABELS[type])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              const taken = new Set(questions.map((q) => q.key));
              onChange([...questions, { key: keyFrom(QUESTION_LABELS[newType], taken), type: newType, label: "", placeholder: null, required: false, hidden: false, options: [], condition: null }]);
            }}
            {...lock}
          >
            {t("addButton")}
          </Button>
        </div>
      )}
    </div>
  );
}
