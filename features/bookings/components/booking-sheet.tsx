"use client";

import { CalendarDays } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { meetingJoinUrl } from "@/features/dashboard/overview";
import { MarkCheckedButton } from "@/features/payments/components/mark-checked-button";
import { needsReview } from "@/features/payments/host-view";
import type { FormatPrefs } from "@/lib/format";
import type { BookingTab, HostBooking } from "../server/service";
import { changeRecipients } from "../change-mail";
import { titleIn } from "../event-name";
import { sheetActions, sheetEdits } from "../team-view";
import { AcceptAction } from "./decision-form";
import { BookingMenu } from "./host-booking-actions";
import { HostBookingDetails } from "./host-booking-row";

/** A team's view of every host (the person runs the team): who hosts the booking and what the list knows of it. */
export type SheetTeamView = { teamId: string; hosts: { id: string; name: string }[]; canReassign: boolean };

/** An administrator looking at a booking they don't host (from Settings > Payments): its details and hosts only. */
export type SheetAdminView = { hosts: { id: string; name: string }[] };

/**
 * One booking beside the list (`/bookings?booking=<uid>`): its details in the body, and in the
 * footer Close, the one action that fits (Accept a request, or Join the call) and a ⋮ for the rest.
 * `team`: the booking as seen in a team's view of every host, by `viewerId`; only what the server
 * allows that viewer is offered. `admin`: an administrator's look at someone else's booking, with
 * none of the hosts' actions (they may still mark its payment checked).
 */
export function BookingSheet({
  b,
  tab,
  prefs,
  now,
  closeHref,
  defaultOpen,
  viewerId,
  team,
  admin,
  paused,
}: {
  b: HostBooking;
  tab: BookingTab;
  prefs: FormatPrefs;
  now: number;
  closeHref: string;
  defaultOpen: boolean;
  viewerId?: string;
  team?: SheetTeamView;
  admin?: SheetAdminView;
  /** The organization takes no new bookings; `canAddBilling`: the viewer is an administrator, who can change that. */
  paused?: { canAddBilling: boolean };
}) {
  const t = useTranslations("bookings");
  const [sent, setSent] = useState<string | null>(null);
  const primary = b.attendees.find((a) => !a.isGuest) ?? b.attendees[0];
  const invitee = { name: primary?.name ?? t("row.invitee"), email: primary?.email ?? "" };
  const isHost = admin ? false : !team || team.hosts.some((h) => h.id === viewerId);
  const can = sheetActions(
    { status: b.status, endAt: b.endAt, canRequestReschedule: b.canRequestReschedule, hasInvitee: Boolean(primary) },
    { tab, now, isHost, runsTeam: Boolean(team), canReassign: team?.canReassign ?? false, paused: Boolean(paused) },
  );
  const edits = !admin && sheetEdits(b, { now, isHost, runsTeam: Boolean(team) });
  const joinUrl = can.join ? meetingJoinUrl(b.locationValue) : null;
  const organizer = team?.hosts.find((h) => h.id === b.organizerId);

  const menuItems = edits || can.decline || can.reschedule !== false || can.reassign || can.cancel !== null || can.noShow !== null;
  const action = can.accept ? (
    <AcceptAction bookingId={b.id} />
  ) : joinUrl ? (
    <SheetAction type="button" onClick={() => window.open(joinUrl, "_blank", "noopener,noreferrer")}>
      {t("sheet.joinCall")}
    </SheetAction>
  ) : undefined;
  const menu = menuItems ? (
    <BookingMenu
      bookingId={b.id}
      teamId={team?.teamId}
      invitee={invitee}
      decline={can.decline}
      reschedule={can.reschedule}
      canAddBilling={paused?.canAddBilling}
      reassign={can.reassign}
      cancel={can.cancel !== null}
      unpaid={b.status === "awaiting_payment"}
      reasonRequired={b.hostReasonRequired}
      noShow={
        can.noShow
          ? {
              // The viewer's own booking reads "You (host)"; someone else's names its organizer.
              host: { noShow: b.hostNoShow, name: b.organizerId === viewerId ? undefined : organizer?.name },
              attendees: b.attendees.map((a) => ({ id: a.id, label: a.isGuest ? a.email : a.name, noShow: a.noShow })),
            }
          : undefined
      }
      edit={edits ? { recipients: changeRecipients(b, viewerId, t("sheet.you")) } : undefined}
      onSent={setSent}
    />
  ) : undefined;

  return (
    <ShellSheet
      icon={CalendarDays}
      title={titleIn(b, t)}
      closeHref={closeHref}
      defaultOpen={defaultOpen}
      // A booking sheet edits nothing: its way back is Close, so it can't be read as cancelling the booking (that is
      // the ⋮'s Cancel booking, with its dialog).
      footer={action || menu ? { action, menu, dismiss: "close" } : undefined}
    >
      {sent && (
        <Alert variant="success" className="mb-4">
          <AlertDescription>{sent}</AlertDescription>
        </Alert>
      )}
      <HostBookingDetails
        b={b}
        prefs={prefs}
        isHost={isHost}
        hosts={(team ?? admin)?.hosts.map((h) => h.name)}
        // A host of the booking checks it here, and so does an administrator who opened it from Settings > Payments.
        reviewAction={(isHost || admin) && b.payment && needsReview(b.payment) ? <MarkCheckedButton paymentId={b.payment.id} /> : undefined}
      />
    </ShellSheet>
  );
}
