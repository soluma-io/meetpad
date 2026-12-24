"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useActionState, useState } from "react";
import { LockedReason } from "@/components/locked-reason";
import { TopBarMenu } from "@/components/overflow-menu";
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
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FormField } from "@/components/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { BILLING_HREF } from "@/features/billing/plan";
import { type ActionState, idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { hostCancelAction, requestRescheduleAction } from "../server/host-actions";
import { teamAdminCancelAction } from "../server/team-actions";
import { DeclineDialog } from "./decision-form";
import { AddGuestsDialog, ChangeLocationDialog } from "./edit-dialogs";
import { NoShowItems, type NoShowPerson } from "./no-show-controls";
import { ReassignDialog } from "./reassign-dialog";

type Invitee = { name: string; email: string };

/**
 * Asks the invitee to pick a new time (BKG-010). Says plainly that an email goes out and that the
 * meeting is not cancelled, and only sends after the host confirms in the dialog.
 */
function RescheduleDialog({
  bookingId,
  invitee,
  open,
  onOpenChange,
  onSent,
}: {
  bookingId: string;
  invitee: Invitee;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSent: (message: string) => void;
}) {
  const t = useTranslations("bookings.rescheduleDialog");
  const st = useServerText();
  const [state, action, pending] = useActionState<ActionState, FormData>(async (prev, formData) => {
    const result = await requestRescheduleAction(prev, formData);
    if (result.status === "success") {
      onOpenChange(false);
      onSent(st(result.message) ?? "");
    }
    return result;
  }, idle);
  const inputId = `reschedule-message-${bookingId}`;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title", { name: invitee.name })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("body", { name: invitee.name, email: invitee.email })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="bookingId" value={bookingId} />
          <div className="flex flex-col gap-2">
            <Label htmlFor={inputId}>{t("messageLabel", { name: invitee.name })}</Label>
            <Input id={inputId} name="reason" maxLength={500} placeholder={t("placeholder")} />
          </div>
          {state.status === "error" && (
            <Alert variant="destructive">
              <AlertDescription>{st(state.message)}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("dontSend")}</AlertDialogCancel>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner />}
              {pending ? t("sending") : t("send")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Cancelling an upcoming booking, with a reason that goes to the invitee (BKG-010), unless it still awaits
 * payment: then the reason is only kept with the booking. With `teamId` it goes
 * through the team's right (an admin or its manager, TEAM-013) instead of the host's own.
 */
function CancelDialog({
  bookingId,
  teamId,
  invitee,
  unpaid,
  reasonRequired,
  open,
  onOpenChange,
}: {
  bookingId: string;
  teamId?: string;
  invitee: Invitee;
  /** Still awaiting payment (PAY-003): confirmed to no one, so nobody is emailed and the checkout closes. */
  unpaid: boolean;
  /** The event type asks the host for a reason to cancel; the server refuses an empty one. */
  reasonRequired: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("bookings.cancelDialog");
  const st = useServerText();
  const [state, action, pending] = useActionState<ActionState, FormData>(teamId ? teamAdminCancelAction : hostCancelAction, idle);
  const inputId = `reason-${bookingId}`;
  const reasonError = state.status === "error" ? state.fieldErrors?.reason : undefined;
  const label = unpaid
    ? t(reasonRequired ? "reasonLabelUnpaidRequired" : "reasonLabelUnpaid")
    : t(reasonRequired ? "reasonLabelRequired" : "reasonLabel", { name: invitee.name });
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title")}</AlertDialogTitle>
          <AlertDialogDescription>{t(unpaid ? "bodyUnpaid" : "body", { name: invitee.name })}</AlertDialogDescription>
        </AlertDialogHeader>
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="bookingId" value={bookingId} />
          {teamId && <input type="hidden" name="teamId" value={teamId} />}
          <FormField label={label} htmlFor={inputId} error={st(reasonError)}>
            <Input
              id={inputId}
              name="reason"
              maxLength={500}
              required={reasonRequired}
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={reasonError ? `${inputId}-error` : undefined}
            />
          </FormField>
          {state.status === "error" && !reasonError && (
            <Alert variant="destructive">
              <AlertDescription>{st(state.message)}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("back")}</AlertDialogCancel>
            <Button type="submit" variant="destructive" disabled={pending}>
              {pending && <Spinner />}
              {t("submit")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * The booking sheet footer's ⋮: Decline a request, Reschedule, Change location, Add guests, Reassign, Cancel booking and, once it is
 * over, Mark no-show. Each opens today's dialog; the dialogs live beside the menu, not in it. `teamId`:
 * Cancel and the no-show marks go through the team's right (a team's view of every host).
 */
export function BookingMenu({
  bookingId,
  teamId,
  invitee,
  decline,
  reschedule,
  canAddBilling = false,
  reassign = false,
  cancel,
  unpaid = false,
  reasonRequired = false,
  noShow,
  edit,
  onSent,
}: {
  bookingId: string;
  teamId?: string;
  invitee: Invitee;
  decline: boolean;
  /** `paused`: drawn off with its reason, as the organization takes no new bookings. */
  reschedule: boolean | "paused";
  /** Beside that reason, the way to Settings > Billing (an administrator's). */
  canAddBilling?: boolean;
  reassign?: boolean;
  cancel: boolean;
  /** The booking still awaits payment: the cancel dialog says nobody is emailed. */
  unpaid?: boolean;
  /** The event type asks the host for a reason to cancel. */
  reasonRequired?: boolean;
  noShow?: { host: { noShow: boolean; name?: string }; attendees: NoShowPerson[] };
  /** Change location and Add guests (BKG-016), with who each change mails. */
  edit?: { recipients: string[] };
  onSent: (message: string) => void;
}) {
  const t = useTranslations("bookings.menu");
  const billing = useTranslations("shell.trial");
  const pausedId = `reschedule-paused-${bookingId}`;
  const [dialog, setDialog] = useState<"decline" | "reschedule" | "reassign" | "cancel" | "location" | "guests" | null>(null);
  const close = (next: boolean) => !next && setDialog(null);
  return (
    <>
      <TopBarMenu>
        {decline && <DropdownMenuItem onSelect={() => setDialog("decline")}>{t("decline")}</DropdownMenuItem>}
        {reschedule === true && <DropdownMenuItem onSelect={() => setDialog("reschedule")}>{t("reschedule")}</DropdownMenuItem>}
        {reschedule === "paused" && (
          <>
            <DropdownMenuItem disabled data-locked="" aria-describedby={pausedId}>
              {t("reschedule")}
            </DropdownMenuItem>
            <LockedReason id={pausedId} role="none" className="max-w-56 px-2 pb-1.5">
              {t("paused")}
            </LockedReason>
            {canAddBilling && (
              // Arrow keys skip the item that is off: the next one says why as well.
              <DropdownMenuItem asChild aria-describedby={pausedId}>
                <Link href={BILLING_HREF}>{billing("addBilling")}</Link>
              </DropdownMenuItem>
            )}
          </>
        )}
        {edit && <DropdownMenuItem onSelect={() => setDialog("location")}>{t("changeLocation")}</DropdownMenuItem>}
        {edit && <DropdownMenuItem onSelect={() => setDialog("guests")}>{t("addGuests")}</DropdownMenuItem>}
        {reassign && <DropdownMenuItem onSelect={() => setDialog("reassign")}>{t("reassign")}</DropdownMenuItem>}
        {cancel && (
          <DropdownMenuItem variant="destructive" onSelect={() => setDialog("cancel")}>
            {t("cancel")}
          </DropdownMenuItem>
        )}
        {noShow && <NoShowItems bookingId={bookingId} host={noShow.host} attendees={noShow.attendees} teamId={teamId} />}
      </TopBarMenu>
      {decline && <DeclineDialog bookingId={bookingId} name={invitee.name} open={dialog === "decline"} onOpenChange={close} />}
      {reschedule === true && <RescheduleDialog bookingId={bookingId} invitee={invitee} open={dialog === "reschedule"} onOpenChange={close} onSent={onSent} />}
      {edit && <ChangeLocationDialog bookingId={bookingId} recipients={edit.recipients} open={dialog === "location"} onOpenChange={close} onSent={onSent} />}
      {edit && <AddGuestsDialog bookingId={bookingId} recipients={edit.recipients} open={dialog === "guests"} onOpenChange={close} onSent={onSent} />}
      {reassign && <ReassignDialog bookingId={bookingId} open={dialog === "reassign"} onOpenChange={close} onSent={onSent} />}
      {cancel && <CancelDialog bookingId={bookingId} teamId={teamId} invitee={invitee} unpaid={unpaid} reasonRequired={reasonRequired} open={dialog === "cancel"} onOpenChange={close} />}
    </>
  );
}
