"use client";

import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useActionState, useEffect } from "react";
import { DANGER_BUTTON_CLASS } from "@/components/config-fields";
import { FormField } from "@/components/form-field";
import { LockedReason } from "@/components/locked-reason";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { type ActionState, idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { deleteAccountAction } from "../server/actions";

const dangerButtonClass = "h-8 rounded-md bg-destructive-soft px-3 text-destructive hover:bg-destructive-soft/80";

/** The typed-email confirmation form (inside the dialog). */
function DeleteAccountForm({ email }: { email: string }) {
  const t = useTranslations("settings.account");
  const serverText = useServerText();
  const [state, action, pending] = useActionState<ActionState, FormData>(deleteAccountAction, idle);
  useEffect(() => {
    // Deliberately a full page load: nothing of the deleted account may survive in client state.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    if (state.status === "success") window.location.assign("/?deleted=1");
  }, [state.status]);
  return (
    <form action={action} className="flex flex-col gap-4">
      <FormField label={t("confirmLabel", { email })} htmlFor="confirm" error={serverText(state.fieldErrors?.confirm)}>
        <Input id="confirm" name="confirm" autoComplete="off" className="h-8" />
      </FormField>
      {state.status === "error" && !state.fieldErrors && (
        <Alert variant="destructive">
          <AlertDescription>{serverText(state.message)}</AlertDescription>
        </Alert>
      )}
      <AlertDialogFooter>
        <AlertDialogCancel className="h-8">{t("cancel")}</AlertDialogCancel>
        <Button type="submit" disabled={pending} className={dangerButtonClass}>
          {pending && <Spinner />}
          {pending ? t("deleting") : t("confirm")}
        </Button>
      </AlertDialogFooter>
    </form>
  );
}

/**
 * The Danger zone's button: an outline button with its icon, opening the typed-email confirmation.
 * `onlyAdmin`: the organization's only administrator can't go (the server refuses it too), so the
 * button is off and says why, with the way out. `locked`: off for another reason (an admin signed in as
 * the member).
 */
export function DeleteAccount({ email, onlyAdmin = false, locked }: { email: string; onlyAdmin?: boolean; locked?: string }) {
  const t = useTranslations("settings.account");
  if (locked || onlyAdmin) {
    return (
      <div className="flex flex-col items-start gap-2">
        <Button type="button" variant="outline" disabled data-locked="" aria-describedby="delete-account-locked" className={DANGER_BUTTON_CLASS}>
          <Trash2 aria-hidden />
          {t("trigger")}
        </Button>
        <LockedReason id="delete-account-locked">
          {locked ?? t.rich("onlyAdmin", {
            users: (chunks) => (
              <Link href="/settings/users" className="font-medium text-foreground underline underline-offset-4">
                {chunks}
              </Link>
            ),
          })}
        </LockedReason>
      </div>
    );
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline" className={DANGER_BUTTON_CLASS}>
          <Trash2 aria-hidden />
          {t("trigger")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("body")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <DeleteAccountForm email={email} />
      </AlertDialogContent>
    </AlertDialog>
  );
}
