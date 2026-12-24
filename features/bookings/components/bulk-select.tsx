"use client";

import { useTranslations } from "next-intl";
import { createContext, type ReactNode, useContext, useId, useMemo, useState, useTransition } from "react";
import { FormField } from "@/components/form-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { useServerText } from "@/lib/i18n/server-text-client";
import { MAX_BULK } from "../bulk-limit";
import { type BulkActionState, bulkCancelAction, bulkNoShowAction, bulkRequestRescheduleAction } from "../server/bulk-actions";
import type { BulkRights } from "../team-view";

/** One row the viewer may act on: what they may do, and how many emails each action sends for it. */
export type BulkItem = {
  id: string;
  rights: BulkRights;
  /** Everyone on it, for a cancel (none for a booking still awaiting payment). */
  cancelMails: number;
  /** Its booker, for a new time (0 when it has none). */
  bookerMails: number;
  reasonRequired: boolean;
};

type Action = "cancel" | "reschedule" | "noShow";

type Selection = { items: Map<string, BulkItem>; selected: Set<string>; toggle: (id: string, on: boolean) => void };

const SelectionContext = createContext<Selection | null>(null);

/** Holds which of the list's bookings are selected (BKG-015); the rows' boxes and the bar read it. */
export function BulkSelection({ items, children }: { items: BulkItem[]; children: ReactNode }) {
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // A booking that left the list (cancelled, moved to another view) is no longer selected.
  const selected = useMemo(() => new Set([...picked].filter((id) => byId.has(id))), [picked, byId]);
  const toggle = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <SelectionContext.Provider value={{ items: byId, selected, toggle }}>
      {children}
      <BulkBar setPicked={setPicked} />
    </SelectionContext.Provider>
  );
}

function useSelection(): Selection {
  const ctx = useContext(SelectionContext);
  if (!ctx) throw new Error("BulkCheckbox and BulkBar belong inside BulkSelection");
  return ctx;
}

/** A row's box. `label`: what the row says, so a screen reader names the booking it selects. */
export function BulkCheckbox({ id, label }: { id: string; label: string }) {
  const { selected, toggle } = useSelection();
  return <Checkbox aria-label={label} checked={selected.has(id)} onCheckedChange={(on) => toggle(id, on === true)} />;
}

/** The selection's count and its actions, at the foot of the list while something is selected. */
function BulkBar({ setPicked }: { setPicked: (next: Set<string>) => void }) {
  const t = useTranslations("bookings.bulk");
  const { items, selected } = useSelection();
  const [dialog, setDialog] = useState<Action | null>(null);
  const [done, setDone] = useState<{ ok: number; failed: number } | null>(null);
  const chosen = [...selected].map((id) => items.get(id)).filter((i): i is BulkItem => Boolean(i));
  const able = (action: Action) => chosen.filter((i) => i.rights[action]);
  const actions = (["cancel", "reschedule", "noShow"] as const).filter((a) => [...items.values()].some((i) => i.rights[a]));
  const finish = (result: BulkActionState) => {
    const results = result.results ?? [];
    setDone({ ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
    // The ones that worked leave the selection; the ones that failed stay, to try again or look at.
    setPicked(new Set(results.filter((r) => !r.ok).map((r) => r.bookingId)));
    setDialog(null);
  };
  if (!selected.size && !done) return null;
  return (
    <div
      data-testid="bulk-bar"
      className="sticky bottom-0 z-10 -mx-2 mt-4 flex flex-wrap items-center gap-2 border-t border-border bg-background px-2 py-2"
    >
      <span role="status" className="mr-auto text-sm">
        {selected.size ? t("selected", { count: selected.size }) : done && t("result", done)}
      </span>
      {selected.size > 0 && (
        <>
          <Button variant="ghost" size="sm" onClick={() => setPicked(new Set())}>
            {t("clear")}
          </Button>
          {actions.map((a) => (
            <Button
              key={a}
              size="sm"
              variant={a === "cancel" ? "destructive" : "outline"}
              disabled={able(a).length === 0}
              onClick={() => {
                setDone(null);
                setDialog(a);
              }}
            >
              {t(`actions.${a}`, { count: able(a).length })}
            </Button>
          ))}
        </>
      )}
      {dialog && (
        <BulkDialog
          action={dialog}
          items={able(dialog)}
          left={selected.size - able(dialog).length}
          onOpenChange={(open) => !open && setDialog(null)}
          onDone={finish}
        />
      )}
    </div>
  );
}

/** Says, before it goes, how many bookings change, how many emails go out and how many of the selection it leaves. */
function BulkDialog({
  action,
  items,
  left,
  onOpenChange,
  onDone,
}: {
  action: Action;
  items: BulkItem[];
  left: number;
  onOpenChange: (open: boolean) => void;
  onDone: (result: BulkActionState) => void;
}) {
  const t = useTranslations("bookings.bulk");
  const st = useServerText();
  const id = useId();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [who, setWho] = useState<"host" | "attendees">("attendees");
  const ids = items.map((i) => i.id);
  const mails = action === "cancel" ? items.reduce((n, i) => n + i.cancelMails, 0) : action === "reschedule" ? items.reduce((n, i) => n + i.bookerMails, 0) : 0;
  const reasonRequired = action === "cancel" && items.some((i) => i.reasonRequired);
  const submit = () =>
    start(async () => {
      const value = text.trim() || undefined;
      const result =
        action === "cancel"
          ? await bulkCancelAction({ bookingIds: ids, reason: value })
          : action === "reschedule"
            ? await bulkRequestRescheduleAction({ bookingIds: ids, message: value })
            : await bulkNoShowAction({ bookingIds: ids, who, noShow: true });
      if (result.results) onDone(result);
      else setError(st(result.message) ?? "");
    });
  return (
    <AlertDialog open onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(`titles.${action}`, { count: items.length })}</AlertDialogTitle>
          <AlertDialogDescription>{t(`mails.${action}`, { count: mails })}</AlertDialogDescription>
        </AlertDialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {left > 0 && <p className="text-sm text-muted-foreground">{t("left", { count: left })}</p>}
          {items.length > MAX_BULK && <p className="text-sm text-destructive">{t("tooMany", { max: MAX_BULK })}</p>}
          {action === "noShow" ? (
            <RadioGroup value={who} onValueChange={(v) => setWho(v as "host" | "attendees")} aria-label={t("who")}>
              {(["attendees", "host"] as const).map((w) => (
                <div key={w} className="flex items-center gap-2">
                  <RadioGroupItem id={`${id}-${w}`} value={w} />
                  <Label htmlFor={`${id}-${w}`}>{t(`whoOptions.${w}`)}</Label>
                </div>
              ))}
            </RadioGroup>
          ) : (
            <FormField label={t(action === "cancel" ? (reasonRequired ? "reasonRequired" : "reason") : "message")} htmlFor={`${id}-text`}>
              <Input id={`${id}-text`} maxLength={500} required={reasonRequired} value={text} onChange={(e) => setText(e.target.value)} />
            </FormField>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("back")}</AlertDialogCancel>
            <Button type="submit" variant={action === "cancel" ? "destructive" : "default"} disabled={pending || items.length > MAX_BULK}>
              {pending && <Spinner />}
              {t(`submit.${action}`, { count: items.length })}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
