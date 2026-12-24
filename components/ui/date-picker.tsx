"use client";

import { useLocale, useTranslations } from "next-intl";
import { CalendarIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Calendar, useCalendarLocale } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { FIELD_TRIGGER_CLASS } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { formatDay } from "@/lib/format";
import { parseIsoDate, toIsoDate } from "@/lib/date-input";

type WeekDay = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type DatePickerProps = {
  id?: string;
  /** Submits the value as `yyyy-MM-dd` through a hidden input, like `<input type="date">` did. */
  name?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Inclusive bounds as `yyyy-MM-dd`. */
  min?: string;
  max?: string;
  placeholder?: string;
  disabled?: boolean;
  /** Shows a clear button once a date is picked; leave off for fields that always need a date. */
  clearable?: boolean;
  weekStartsOn?: number;
  className?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
};

/**
 * shadcn date picker (Popover + Calendar) that drops in where `<input type="date">` was: it
 * speaks the same `yyyy-MM-dd` strings and works both controlled and inside server-action forms.
 */
export function DatePicker({
  id,
  name,
  value,
  defaultValue,
  onValueChange,
  min,
  max,
  placeholder: placeholderProp,
  disabled,
  clearable,
  weekStartsOn,
  className,
  ...aria
}: DatePickerProps) {
  const t = useTranslations("ui.datePicker");
  const locale = useCalendarLocale();
  const language = useLocale();
  const placeholder = placeholderProp ?? t("pick");
  const [open, setOpen] = useState(false);
  const [internal, setInternal] = useState(defaultValue ?? "");
  const current = value ?? internal;
  const selected = parseIsoDate(current);
  const minDate = parseIsoDate(min);
  const maxDate = parseIsoDate(max);

  const commit = (next: string) => {
    if (value === undefined) setInternal(next);
    onValueChange?.(next);
  };

  return (
    <div className={cn("relative flex w-full items-center", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            disabled={disabled}
            data-empty={!selected}
            data-slot="date-picker-trigger"
            className={cn(FIELD_TRIGGER_CLASS, "h-8 w-full justify-start max-medium:h-10 text-left data-[empty=true]:text-muted-foreground", clearable && selected && "pr-8")}
            {...aria}
          >
            <CalendarIcon aria-hidden className="text-muted-foreground" />
            <span className="truncate">{/* The app's one way of writing a day, as the page's own text writes the same date. */}
              {selected ? formatDay(current, language) : placeholder}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={selected}
            defaultMonth={selected ?? minDate}
            weekStartsOn={weekStartsOn as WeekDay | undefined}
            locale={locale}
            disabled={[...(minDate ? [{ before: minDate }] : []), ...(maxDate ? [{ after: maxDate }] : [])]}
            onSelect={(date) => {
              commit(date ? toIsoDate(date) : "");
              setOpen(false);
            }}
            autoFocus
          />
        </PopoverContent>
      </Popover>
      {clearable && selected && !disabled && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="absolute right-1.5"
          aria-label={t("clear")}
          onClick={() => commit("")}
        >
          <XIcon aria-hidden />
        </Button>
      )}
      {name && <input type="hidden" name={name} value={current} />}
    </div>
  );
}
