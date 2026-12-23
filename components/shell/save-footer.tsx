"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { Keeps } from "@/lib/leave-guard";
import { NOT_SAVED_FIELDS, SAVE_OFFLINE } from "@/lib/save-form";
import { useLeaveGuard } from "./leave-guard";
import { SheetAction } from "./sheet-shortcut";

/**
 * A full-page editor's footer (layout standard: Save is never in the top bar): PageFrame's `footer`,
 * pinned to the foot of the main view across its width. Its contents end on the content's right
 * edge (the form column's on a form page, docs/04-development/ui-shell.md): a note on the left
 * (unsaved changes, an error), then Cancel, Save with its ⌘↵, and the page's ⋮ when it has one.
 * Every editor has Cancel, an outline button the size of Save, back to where the top bar's back
 * arrow leads (the list the item belongs to). Save presses on ⌘↵ wherever focus is in the page.
 * While the page has unsaved changes (`dirty`), leaving it asks first (components/shell/leave-guard.tsx),
 * Cancel too: it is a link off the page like the back arrow.
 */
export function SaveFooter({ form, label, dirty, keeps, disabled, saving, cancel, menu, note }: {
  /** The `<form id>` Save submits. */
  form: string;
  /**
   * Whether the page holds changes Save has not sent: leaving then asks first. Every page says so;
   * null when the form guards itself (one the server draws the footer for, with useLeaveGuard).
   */
  dirty: boolean | null;
  /** Where else the changes stay (the editor's other sections); the same page always keeps them. */
  keeps?: Keeps;
  label: string;
  disabled?: boolean;
  saving?: boolean;
  /** Where Cancel goes: the list the item belongs to. */
  cancel: { href: string; label: string };
  menu?: ReactNode;
  note?: ReactNode;
}) {
  useLeaveGuard(dirty === true, keeps);
  return (
    <div
      data-shell="save-footer"
      className="sticky bottom-0 z-10 -mx-4 mt-auto flex min-h-12 items-center border-t border-border bg-background px-4 py-2"
    >
      <div className="flex w-full max-w-(--content-max) min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground" aria-live="polite">{note}</div>
        <Button asChild variant="outline" size="primary" className="max-medium:h-12 max-medium:flex-1 max-medium:text-[15px]" data-save-cancel>
          <Link href={cancel.href}>{cancel.label}</Link>
        </Button>
        <SheetAction form={form} disabled={disabled || saving} scope="page">
          {saving && <Spinner className="size-3" />}
          {label}
        </SheetAction>
        {menu}
      </div>
    </div>
  );
}

/** What a footer needs to know of a save form (lib/use-save-form.ts). */
export type FooterForm = { dirty: boolean; saving: boolean; saved: boolean; message?: string; reset: () => void };

/** The footer's note for a save form: a refused save or unsaved changes, each with Discard; else "Saved." after a save. */
export function SaveFormNote({ form }: { form: FooterForm }) {
  const t = useTranslations("ui.saveFooter");
  if (form.saving) return null;
  const discard = form.dirty && (
    <>
      {" · "}
      <button type="button" onClick={form.reset} className="underline underline-offset-2 hover:text-foreground">
        {t("discard")}
      </button>
    </>
  );
  const refused = form.message === NOT_SAVED_FIELDS ? t("notSaved") : form.message === SAVE_OFFLINE ? t("offline") : form.message;
  if (refused)
    return (
      <>
        <span className="text-destructive">{refused}</span>
        {discard}
      </>
    );
  if (form.dirty)
    return (
      <>
        {t("unsaved")}
        {discard}
      </>
    );
  return form.saved ? <span role="status">{t("saved")}</span> : null;
}

/** The save footer of a page whose form is a save form: Save while there are changes, the note beside Cancel. */
export function FormSaveFooter({ form, formId, cancelHref }: { form: FooterForm; formId: string; cancelHref: string }) {
  const t = useTranslations("ui.saveFooter");
  return (
    <SaveFooter
      form={formId}
      label={t("save")}
      dirty={form.dirty}
      disabled={!form.dirty}
      saving={form.saving}
      note={<SaveFormNote form={form} />}
      cancel={{ href: cancelHref, label: t("cancel") }}
    />
  );
}

/**
 * A footer for a form drawn further down the page than its frame (a team's Settings tab: the page draws the frame,
 * the tab the form). The form reports itself with useFooterForm; SlotSaveFooter, the frame's footer, shows it.
 */
const FooterSlot = createContext<{ form: FooterForm | null; set: (form: FooterForm | null) => void } | null>(null);

export function FooterFormSlot({ children }: { children: ReactNode }) {
  const [form, set] = useState<FooterForm | null>(null);
  return <FooterSlot.Provider value={{ form, set }}>{children}</FooterSlot.Provider>;
}

export function useFooterForm(form: FooterForm) {
  const slot = useContext(FooterSlot);
  const set = slot?.set;
  const { dirty, saving, saved, message, reset } = form;
  useEffect(() => {
    set?.({ dirty, saving, saved, message, reset });
  }, [set, dirty, saving, saved, message, reset]);
  useEffect(() => () => set?.(null), [set]);
}

export function SlotSaveFooter({ formId, cancelHref }: { formId: string; cancelHref: string }) {
  const form = useContext(FooterSlot)?.form;
  return <FormSaveFooter form={form ?? { dirty: false, saving: false, saved: false, reset: () => {} }} formId={formId} cancelHref={cancelHref} />;
}
