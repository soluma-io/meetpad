"use client";

import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { LockProps } from "../managed";

/**
 * One setting turned on or off: a switch, its label and an optional line under it. A checkbox is
 * only for picking items from a list (docs/04-development/ui-shell.md, "Controls").
 */
export function SettingSwitch({ id, label, checked, onChange, hint, disabled, lock }: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  hint?: string;
  disabled?: boolean;
  /** Off because the team's template sets it; its label stays as dark as the others, to be read. */
  lock?: LockProps;
}) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <Field orientation="horizontal" data-disabled={disabled || undefined}>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        {...lock}
        aria-describedby={[hintId, lock?.["aria-describedby"]].filter(Boolean).join(" ") || undefined}
      />
      <FieldContent>
        <FieldLabel htmlFor={id} className="font-normal">
          {label}
        </FieldLabel>
        {hint && (
          <FieldDescription id={hintId} className="text-xs">
            {hint}
          </FieldDescription>
        )}
      </FieldContent>
    </Field>
  );
}

const num = (value: string) => (value === "" ? 0 : Number(value));

/** A whole number; empty reads as 0 (the schema names a wrong one). */
export function NumberInput({ id, value, onChange, min, max, step, className = "w-40", invalid, lock }: {
  id: string;
  value: number | null | undefined;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
  invalid?: boolean;
  lock?: LockProps;
}) {
  return (
    <Input
      id={id}
      type="number"
      min={min}
      max={max}
      step={step}
      className={className}
      value={value ?? ""}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? `${id}-error` : undefined}
      onChange={(e) => onChange(num(e.target.value))}
      {...lock}
    />
  );
}

/** A number that may be left empty (null). */
export function OptionalNumberInput({ id, value, onChange, min, max, step, className = "w-40", invalid, disabled, lock }: {
  id: string;
  disabled?: boolean;
  value: number | null | undefined;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
  invalid?: boolean;
  lock?: LockProps;
}) {
  return (
    <Input
      id={id}
      type="number"
      min={min}
      max={max}
      step={step}
      className={className}
      value={value ?? ""}
      disabled={disabled}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? `${id}-error` : undefined}
      onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
      {...lock}
    />
  );
}
