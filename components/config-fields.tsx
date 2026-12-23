"use client";

import { RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ComponentProps, type ReactNode, useState } from "react";
import { FIELD_LABEL_CLASS } from "@/components/form-field";
import { LockedReason } from "@/components/locked-reason";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import type { Autosave } from "@/lib/use-autosave";

/**
 * Controls for a configuration page (rule 13), each bound to one field of a page's useAutosave:
 * a text field saves half a second after typing stops (and on leaving it), a select or a switch
 * at once. A refused save shows its error under the field and keeps the value in it.
 */
type Values = Record<string, unknown>;
type Bound<V extends Values> = { form: Autosave<V>; name: keyof V & string };

/**
 * A control drawn off, with its reason (the server refuses the change too). `locked`: why, and who can
 * change it, drawn in the hint's place. `lockedBy`: the id of a reason drawn once for the whole form.
 */
export type Lockable = { locked?: ReactNode; lockedBy?: string };

/** What a locked control carries; nothing for one that works. It goes last, over the control's own. */
export function lockProps(name: string, { locked, lockedBy }: Lockable, hint?: ReactNode, error?: string) {
  if (!locked && !lockedBy) return {};
  // Under a form-wide reason the field keeps its own line: its error when a save was refused, else its hint.
  const own = error ? `${name}-error` : hint ? `${name}-hint` : undefined;
  return {
    disabled: true,
    "data-locked": "",
    "aria-invalid": undefined,
    "aria-describedby": locked ? `${name}-locked` : [own, lockedBy].filter(Boolean).join(" "),
  };
}

/** 32 high (40 on a phone) and the column's width. */
export const CONFIG_FIELD_CLASS = "h-8 w-full max-medium:h-10";

const describedBy = (name: string, error?: string, hint?: ReactNode) =>
  error ? `${name}-error` : hint ? `${name}-hint` : undefined;

/** The small label above, the control, then its hint, its error, or why it is off. */
export function ConfigField({ name, label, hint, error: refused, locked, children }: {
  name: string; label: string; hint?: ReactNode; error?: string; locked?: ReactNode; children: ReactNode;
}) {
  const error = locked ? undefined : refused;
  return (
    <div data-invalid={error ? true : undefined} className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={name} className={FIELD_LABEL_CLASS}>{label}</label>
      {children}
      {locked && <LockedReason id={`${name}-locked`}>{locked}</LockedReason>}
      {hint && !error && !locked && <FieldDescription id={`${name}-hint`} className="text-xs">{hint}</FieldDescription>}
      {error && <FieldError id={`${name}-error`} className="text-xs">{error}</FieldError>}
    </div>
  );
}

export function TextSetting<V extends Values>({ form, name, label, hint, multiline, prefix, locked, lockedBy, ...input }: Bound<V> & Lockable & {
  label: string; hint?: ReactNode; multiline?: boolean; placeholder?: string; maxLength?: number; required?: boolean;
  /** Text before the field, inside its frame (a host before a username). */
  prefix?: string;
  autoComplete?: string;
  spellCheck?: boolean;
}) {
  const error = form.errors[name];
  const common = {
    id: name,
    name,
    value: String(form.values[name] ?? ""),
    onChange: (e: { target: { value: string } }) => form.set(name, e.target.value as V[typeof name], { debounce: true }),
    onBlur: () => form.flush(name),
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy(name, error, hint),
    ...input,
    ...lockProps(name, { locked, lockedBy }, hint, error),
  };
  return (
    <ConfigField name={name} label={label} hint={hint} error={error} locked={locked}>
      {multiline ? (
        <Textarea rows={3} {...common} />
      ) : prefix ? (
        // One prefixed-field look across the app: the input group, its prefix an addon.
        // Off, only the field itself fades: the prefix is text to read.
        <InputGroup className="has-disabled:bg-background has-disabled:opacity-100 dark:has-disabled:bg-background max-medium:h-10">
          <InputGroupAddon className="max-w-[55%] font-normal">
            <span className="truncate" dir="ltr">{prefix}</span>
          </InputGroupAddon>
          <InputGroupInput {...common} />
        </InputGroup>
      ) : (
        <Input {...common} className={CONFIG_FIELD_CLASS} />
      )}
    </ConfigField>
  );
}

/**
 * A read-only value in a field: the column's width and as tall as the value, which wraps (anywhere, for an address or
 * a key) so it is read whole, never one line that scrolls inside its field. One line is the height of a text field,
 * 32 (40 on a phone). It can still be selected and copied. `code`: an address, a key, a secret, in the code font.
 *
 * The height comes from a hidden copy of the value in the same grid cell, set in the field's box and type: the field
 * stretches to it. CSS `field-sizing: content` would do it alone, but not every browser has it (Firefox).
 */
export function ReadOnlyValue({ code, className, ...props }: Omit<ComponentProps<"textarea">, "readOnly" | "rows"> & { code?: boolean }) {
  // The padding centres one line in the field's height: 24 px text on a phone, 20 px from 768 px; code is 16 px.
  const box = cn(
    "min-h-8 border px-2.5 text-base wrap-anywhere whitespace-pre-wrap md:text-sm max-medium:min-h-10 [grid-area:1/1]",
    code ? "py-[7px] font-mono text-xs md:text-xs max-medium:py-[11px]" : "py-[3px] md:py-[5px] max-medium:py-[7px]",
  );
  const value = String(props.value ?? props.defaultValue ?? "");
  return (
    <div className="grid w-full min-w-0">
      <Textarea readOnly rows={1} className={cn(box, "resize-none overflow-hidden", className)} {...props} />
      {/* A trailing space keeps a last empty line's height, as the field keeps it. */}
      <span aria-hidden data-read-only-twin className={cn(box, "invisible block border-transparent")}>
        {`${value} `}
      </span>
    </div>
  );
}

/**
 * A value shown, not edited (rule 14's Email): the small label above and the value in a quiet read-only field the
 * column's width, whole (`ReadOnlyValue`). `action`: a button beside it (Copy).
 */
export function ReadOnlySetting({ id, label, value, hint, hideLabel, code, action }: {
  id: string; label: string; value: string; hint?: ReactNode;
  /** The section's heading already names it (Email): the field keeps its name for screen readers only. */
  hideLabel?: boolean;
  code?: boolean;
  action?: ReactNode;
}) {
  const quiet = "bg-muted/60 text-muted-foreground focus-visible:ring-0";
  const described = hint ? `${id}-hint` : undefined;
  const box = <ReadOnlyValue id={id} value={value} code={code} aria-label={hideLabel ? label : undefined} aria-describedby={described} className={quiet} />;
  const field = action ? (
    <div className="flex min-w-0 items-start gap-2">
      {box}
      {action}
    </div>
  ) : (
    box
  );
  if (hideLabel) {
    // No label of its own, but the same action and hint as any read-only setting.
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        {field}
        {hint && <FieldDescription id={described} className="text-xs">{hint}</FieldDescription>}
      </div>
    );
  }
  return (
    <ConfigField name={id} label={label} hint={hint}>
      {field}
    </ConfigField>
  );
}

/** Fields side by side where they fit, each at least 240 wide (Twenty's name fields). */
export function ConfigFieldRow({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-3">{children}</div>;
}

export function SelectSetting<V extends Values>({ form, name, label, hint, options, onPick, shown, locked, lockedBy }: Bound<V> & Lockable & {
  label: string; hint?: ReactNode;
  /** What a control that is off shows when the form does not hold its value (someone else set it). */
  shown?: string;
  /** Pairs keep their order; a record's integer-like keys would sort first. */
  options: Record<string, string> | readonly (readonly [string, string])[];
  onPick?: (value: string) => void;
}) {
  const error = form.errors[name];
  const entries = Array.isArray(options) ? options : Object.entries(options);
  const value = shown ?? form.values[name];
  return (
    <ConfigField name={name} label={label} hint={hint} error={error} locked={locked}>
      <Select
        value={String(value)}
        onValueChange={(next) => {
          onPick?.(next);
          // A number field (week start) keeps its type.
          form.set(name, (typeof value === "number" ? Number(next) : next) as V[typeof name]);
        }}
      >
        <SelectTrigger
          id={name}
          className={cn(CONFIG_FIELD_CLASS, "data-[size=default]:h-8 max-medium:data-[size=default]:h-10")}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(name, error, hint)}
          {...lockProps(name, { locked, lockedBy }, hint, error)}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {entries.map(([v, l]) => (
            <SelectItem key={v} value={v}>{l}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </ConfigField>
  );
}

export function ComboboxSetting<V extends Values>({ form, name, label, hint, options, searchPlaceholder, emptyText, className, children, locked, lockedBy }: Bound<V> & Lockable & {
  label: string; hint?: ReactNode; options: readonly ComboboxOption[]; searchPlaceholder: string; emptyText: string; className?: string;
  /** Drawn over the field's end (the time zone's clock). */
  children?: ReactNode;
}) {
  const error = form.errors[name];
  return (
    <ConfigField name={name} label={label} hint={hint} error={error} locked={locked}>
      <div className="relative">
        <Combobox
          id={name}
          options={options}
          value={String(form.values[name])}
          onValueChange={(v) => form.set(name, v as V[typeof name])}
          searchPlaceholder={searchPlaceholder}
          emptyText={emptyText}
          className={cn(CONFIG_FIELD_CLASS, className)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(name, error, hint)}
          {...lockProps(name, { locked, lockedBy }, hint, error)}
        />
        {children}
      </div>
    </ConfigField>
  );
}

/** On/off settings that belong together: one bordered list (the page's only box). */
export function SwitchList({ children }: { children: ReactNode }) {
  return <div className="flex flex-col divide-y divide-border rounded-lg border border-border">{children}</div>;
}

/** A row: title, description, the switch at the end; its error under the description. */
export function SwitchSetting<V extends Values>({ form, name, title, description, onPick, locked, lockedBy }: Bound<V> & Lockable & {
  title: string; description?: ReactNode; onPick?: (checked: boolean) => void;
}) {
  const error = locked ? undefined : form.errors[name];
  return (
    <div data-invalid={error ? true : undefined} className="flex min-h-14 items-center gap-3 px-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={name} className="text-sm font-medium">{title}</label>
        {locked && <LockedReason id={`${name}-locked`}>{locked}</LockedReason>}
        {description && !locked && <span id={`${name}-hint`} className="text-xs text-muted-foreground">{description}</span>}
        {error && <FieldError id={`${name}-error`} className="text-xs">{error}</FieldError>}
      </div>
      <Switch
        id={name}
        checked={Boolean(form.values[name])}
        onCheckedChange={(checked) => {
          onPick?.(checked);
          form.set(name, checked as V[typeof name]);
        }}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(name, error, description)}
        {...lockProps(name, { locked, lockedBy }, description, error)}
      />
    </div>
  );
}

/**
 * A colour: a picker and a hex field (blank is the built-in default, shown as the placeholder).
 * The picker saves at once; the hex field like any text.
 */
export function ColorSetting<V extends Values>({ form, name, label, placeholder, blank, hint, locked, lockedBy }: Bound<V> & Lockable & {
  label: string; placeholder: string; hint?: ReactNode;
  /** What a blank field shows; the placeholder colour is the default by default. */
  blank?: string;
}) {
  const t = useTranslations("ui.configFields");
  const error = form.errors[name];
  const value = String(form.values[name] ?? "");
  const off = Boolean(locked || lockedBy);
  const valid = /^#[0-9a-f]{6}$/i.test(value);
  return (
    <ConfigField name={name} label={label} hint={hint} error={error} locked={locked}>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={t("colorPicker", { label })}
          value={valid ? value.toLowerCase() : /^#[0-9a-f]{6}$/i.test(placeholder) ? placeholder.toLowerCase() : "#000000"}
          onChange={(e) => form.set(name, e.target.value as V[typeof name], { debounce: true })}
          onBlur={() => form.flush(name)}
          disabled={off}
          className="h-8 w-10 shrink-0 cursor-pointer rounded-lg border border-input bg-background p-1 disabled:cursor-not-allowed disabled:opacity-50 max-medium:h-10"
        />
        <Input
          id={name}
          name={name}
          value={value}
          onChange={(e) => form.set(name, e.target.value.trim() as V[typeof name], { debounce: true })}
          onBlur={() => form.flush(name)}
          placeholder={blank ?? `${placeholder} (default)`}
          maxLength={7}
          spellCheck={false}
          className={cn(CONFIG_FIELD_CLASS, "font-mono")}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(name, error, hint)}
          {...lockProps(name, { locked, lockedBy }, hint, error)}
        />
        {value && !off && (
          <Button type="button" variant="outline" className="h-8 shrink-0 max-medium:h-10" onClick={() => form.set(name, "" as V[typeof name])}>
            <RotateCcw aria-hidden />
            {t("reset")}
          </Button>
        )}
      </div>
    </ConfigField>
  );
}

/** The last section of its tab: "Danger zone", what it does, and an outline button with its icon (behind a confirm). */
export function DangerZone({ description, children }: { description: ReactNode; children: ReactNode }) {
  const t = useTranslations("ui.configFields");
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="danger-zone" className="text-sm font-semibold">{t("dangerZone")}</h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <div>{children}</div>
    </section>
  );
}

/**
 * An entity page's admin actions (rule 14): small outline buttons in a row, the destructive one
 * last in the danger colour (DANGER_BUTTON_CLASS); each asks to confirm where it cannot be undone.
 */
export function ConfigActions({ children, error }: { children: ReactNode; error?: string }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 medium:flex-row medium:flex-wrap">{children}</div>
      {error && <FieldError role="alert" className="text-xs">{error}</FieldError>}
    </div>
  );
}

/** The outline button in the danger colour; it carries its icon (a bin). */
export const DANGER_BUTTON_CLASS = "h-8 border-destructive/60 bg-transparent text-destructive hover:bg-destructive/10 hover:text-destructive";

/**
 * What a screen reader hears as the page saves (the page itself shows only errors, as Twenty).
 * Also wraps the column in a form, so Enter in a field saves it rather than reloading the page.
 */
export function ConfigForm<V extends Values>({ form, id, children, className }: {
  /** A page's autosave, or (an item's own page, saved from its footer) its save form. */
  form: Autosave<V> | (Autosave<V> & { submit: () => Promise<void> });
  /** The form's id, for the save footer's Save. */
  id?: string;
  children: ReactNode;
  className?: string;
}) {
  // Nothing to say until the first change; a save form's footer says it on the page.
  const [touched, setTouched] = useState(false);
  const footer = "submit" in form;
  if (form.saving && !touched && !footer) setTouched(true);
  const t = useTranslations("ui.configFields");
  const status = !touched ? "" : form.saving ? t("saving") : Object.keys(form.errors).length ? t("notSaved") : form.dirty ? "" : t("saved");
  return (
    <form
      id={id}
      noValidate
      data-saving={form.saving || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if ("submit" in form) {
          void form.submit();
          return;
        }
        const field = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("name") ?? (document.activeElement as HTMLInputElement | null)?.name;
        if (field && field in form.values) form.flush(field as keyof V & string);
      }}
      className={cn("flex min-w-0 flex-col gap-8", className)}
    >
      <p role="status" className="sr-only">{status}</p>
      {children}
    </form>
  );
}
