"use client";

import { useLocale, useTranslations } from "next-intl";
import { useActionState, useId, useState } from "react";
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
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { type ActionState, idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { addGuestsAction, changeLocationAction } from "../server/edit-actions";

const KINDS = ["link", "in_person", "phone_host"] as const;
type Kind = (typeof KINDS)[number];

type DialogProps = {
  bookingId: string;
  /** Who the change mails, by name (a guest by address, the viewer as "you"): said before it is made. */
  recipients: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSent: (message: string) => void;
};

/** One line of who gets mail: "3 people get an updated invitation: Bob, ann@example.com and you." */
function Recipients({ line }: { line: string }) {
  return <p className="text-sm text-muted-foreground">{line}</p>;
}

function useList() {
  const locale = useLocale();
  return (names: string[]) => new Intl.ListFormat(locale, { type: "conjunction" }).format(names);
}

/** A new place for the meeting (BKG-016): a video link, an address, or a number to call. Its time stays. */
export function ChangeLocationDialog({ bookingId, recipients, open, onOpenChange, onSent }: DialogProps) {
  const t = useTranslations("bookings.editDialog");
  const st = useServerText();
  const list = useList();
  const id = useId();
  const [kind, setKind] = useState<Kind>("link");
  const [state, action, pending] = useActionState<ActionState, FormData>(async (_prev, form) => {
    const result = await changeLocationAction(bookingId, { kind: form.get("kind"), value: String(form.get("value") ?? "") });
    if (result.status === "success") {
      onOpenChange(false);
      onSent(st(result.message) ?? "");
    }
    return result;
  }, idle);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("locationTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("locationBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="kind" value={kind} />
          <FormField label={t("kind")} htmlFor={`${id}-kind`}>
            <Select value={kind} onValueChange={(v) => setKind(v as Kind)}>
              <SelectTrigger id={`${id}-kind`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(`kinds.${k}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
          <FormField label={t(`values.${kind}`)} htmlFor={`${id}-value`}>
            <Input
              id={`${id}-value`}
              name="value"
              required
              maxLength={500}
              type={kind === "link" ? "url" : kind === "phone_host" ? "tel" : "text"}
              pattern={kind === "link" ? "https://.+" : undefined}
              placeholder={kind === "link" ? "https://" : undefined}
            />
          </FormField>
          <Recipients line={t("locationMail", { count: recipients.length, names: list(recipients) })} />
          {state.status === "error" && (
            <Alert variant="destructive">
              <AlertDescription>{st(state.message)}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("back")}</AlertDialogCancel>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner />}
              {t("locationSubmit")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The addresses typed, one a line (or comma-separated), without blanks and repeats. */
export function guestAddresses(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];
}

/** More guests on a booking (BKG-016): each new one gets the invitation, everyone already on it an update. */
export function AddGuestsDialog({ bookingId, recipients, open, onOpenChange, onSent }: DialogProps) {
  const t = useTranslations("bookings.editDialog");
  const st = useServerText();
  const list = useList();
  const id = useId();
  const [text, setText] = useState("");
  const emails = guestAddresses(text);
  const [state, action, pending] = useActionState<ActionState, FormData>(async () => {
    const result = await addGuestsAction(bookingId, { emails });
    if (result.status === "success") {
      onOpenChange(false);
      setText("");
      onSent(st(result.message) ?? "");
    }
    return result;
  }, idle);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("guestsTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("guestsBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <form action={action} className="flex flex-col gap-4">
          <FormField label={t("guestsLabel")} htmlFor={`${id}-emails`}>
            <Textarea id={`${id}-emails`} name="emails" rows={3} required value={text} onChange={(e) => setText(e.target.value)} />
          </FormField>
          <Recipients
            line={
              emails.length
                ? t("guestsMail", { guests: emails.length, count: recipients.length, names: list(recipients) })
                : t("guestsMailNone", { count: recipients.length, names: list(recipients) })
            }
          />
          {state.status === "error" && (
            <Alert variant="destructive">
              <AlertDescription>{st(state.message)}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("back")}</AlertDialogCancel>
            <Button type="submit" disabled={pending || emails.length === 0 || emails.length > 10}>
              {pending && <Spinner />}
              {t("guestsSubmit", { count: emails.length })}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
