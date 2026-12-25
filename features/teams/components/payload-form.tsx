"use client";

import { useTranslations } from "next-intl";
import { type ComponentProps, type ReactNode, useActionState, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { type ActionState, idle } from "@/lib/actions";
import { useReportEditorDirty } from "@/features/event-types/editor/extra-dirty";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";

type Props<S extends ActionState> = {
  action: (prev: S, formData: FormData) => Promise<S>;
  payload: unknown;
  submitLabel: string;
  /** The form's fields, given the field errors of the last answer (translated) and that answer itself. */
  children?: (errors: Partial<Record<string, string>>, state: S) => ReactNode;
  variant?: ComponentProps<typeof Button>["variant"];
  className?: string;
  /** Extra classes for the submit button itself (e.g. an outline button in the destructive colour). */
  buttonClassName?: string;
  /** Screen-reader name when the visible label is ambiguous (e.g. many "Remove" buttons). */
  submitAriaLabel?: string;
  /** Ask first (destructive actions): the submit button opens this dialog, which submits on confirm. */
  confirm?: { title: string; description: string; action: string };
  /** Names the form so a button elsewhere (a sheet's footer, the top bar) submits it with `form=`; then it draws no button of its own. */
  formId?: string;
  /** Drawn before the label (an outline button with its icon, rule 9). */
  icon?: ReactNode;
  /**
   * Part of the event type editor (a team's hosts, a managed type's assignments): it draws no button,
   * and the editor's Save sends it too while it has changes (`data-editor-extra`, `data-dirty`).
   */
  editorExtra?: boolean;
  /**
   * With `editorExtra`: a save still has work to do though the payload is unchanged (a take-over agreed, copies the
   * stored settings no longer match), so the editor's Save sends it too.
   */
  owed?: boolean;
};

/** A form that posts its state as the JSON `payload` field (see `parsePayload`), with feedback. */
export function PayloadForm<S extends ActionState = ActionState>({
  action,
  payload,
  submitLabel,
  children,
  variant = "default",
  className,
  buttonClassName,
  submitAriaLabel,
  confirm,
  formId,
  icon,
  editorExtra,
  owed,
}: Props<S>) {
  const t = useTranslations("teams.payload");
  const st = useServerText();
  // S only adds fields to ActionState (React can't see through `Awaited<S>` of a type parameter).
  const [answer, formAction, pending] = useActionState(action as unknown as (prev: ActionState, formData: FormData) => Promise<ActionState>, idle);
  const state = answer as S;
  const formRef = useRef<HTMLFormElement>(null);
  const json = JSON.stringify(payload);
  // Changes since the last successful save (what the editor's Save sends along).
  const [baseline, setBaseline] = useState(json);
  const [sent, setSent] = useState(json);
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    if (state.status === "success") setBaseline(sent);
  }
  const dirty = Boolean(editorExtra) && (json !== baseline || Boolean(owed));
  useReportEditorDirty(editorExtra ? dirty : null);
  const errors = Object.fromEntries(Object.entries(state.fieldErrors ?? {}).map(([key, message]) => [key, st(message)]));
  return (
    <form
      id={formId}
      ref={formRef}
      action={formAction}
      data-editor-extra={editorExtra || undefined}
      data-dirty={dirty || undefined}
      onSubmit={(event) => {
        setSent(json);
        submitWithoutReset(formAction)(event);
      }}
      className={className ?? "flex flex-col gap-3"}
    >
      <input type="hidden" name="payload" value={json} />
      {children?.(errors, state)}
      <div className="flex flex-wrap items-center gap-3">
        {formId || editorExtra ? null : confirm ? (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant={variant} className={buttonClassName} disabled={pending} aria-label={submitAriaLabel}>
                {pending ? <Spinner /> : icon}
                {pending ? t("saving") : submitLabel}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
                <AlertDialogDescription>{confirm.description}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={() => formRef.current?.requestSubmit()}>
                  {confirm.action}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : (
          <Button type="submit" variant={variant} className={buttonClassName} disabled={pending} aria-label={submitAriaLabel}>
            {pending ? <Spinner /> : icon}
            {pending ? t("saving") : submitLabel}
          </Button>
        )}
        {state.message && (
          <Alert variant={state.status === "error" ? "destructive" : "success"} className="w-auto">
            <AlertDescription>{st(state.message)}</AlertDescription>
          </Alert>
        )}
      </div>
    </form>
  );
}
