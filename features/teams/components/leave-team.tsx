"use client";

import { LogOut } from "lucide-react";
import { useTranslations } from "next-intl";
import { useActionState, useEffect, useState } from "react";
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
import { idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { type LeavePreview, leaveTeamAction, previewLeaveAction } from "../server/actions";

/** Leave team, the last item of the team page's ⋮: opens the confirmation, which lives outside the menu. */
export function LeaveTeamItem({ onSelect }: { onSelect: () => void }) {
  const t = useTranslations("teams.leave");
  return (
    <DropdownMenuItem variant="destructive" onSelect={onSelect}>
      <LogOut aria-hidden />
      {t("item")}
    </DropdownMenuItem>
  );
}

/**
 * Leave's confirmation (TEAM-022). On opening it asks the server what leaving would do now (nothing
 * is changed): how many of the person's upcoming bookings of the team's event types go to another
 * host, and how many are cancelled because nobody is free, or why they may not leave (the team's
 * last manager). Leave posts the form; the server decides again under its locks, so a second
 * manager leaving meanwhile is refused here with the same reason.
 */
export function LeaveTeamDialog({ teamId, teamName, open, onOpenChange }: { teamId: string; teamName: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {/* The content mounts on each opening, so it asks the server afresh every time. */}
      <AlertDialogContent>{open && <LeaveTeamForm teamId={teamId} teamName={teamName} />}</AlertDialogContent>
    </AlertDialog>
  );
}

function LeaveTeamForm({ teamId, teamName }: { teamId: string; teamName: string }) {
  const t = useTranslations("teams.leave");
  const st = useServerText();
  const [preview, setPreview] = useState<LeavePreview | null>(null);
  const [state, formAction, pending] = useActionState(leaveTeamAction.bind(null, teamId), idle);
  useEffect(() => {
    let live = true;
    previewLeaveAction(teamId).then(
      (answer) => live && setPreview(answer),
      () => live && setPreview({ status: "error", message: t("failed") }),
    );
    return () => {
      live = false;
    };
  }, [teamId, t]);
  const refused = preview?.status === "error" ? st(preview.message) : state.status === "error" ? (st(state.message) ?? t("failed")) : null;
  const affected = preview?.status === "ok" ? preview.reassigned + preview.cancelled : 0;
  // What leaving does is said only once the server says it may happen: a refusal is the dialog's
  // one line (with Stay), never under a body that reads as if leaving went ahead.
  return (
    <form action={formAction} className="contents">
      <AlertDialogHeader>
        <AlertDialogTitle>{t("title", { team: teamName })}</AlertDialogTitle>
        {refused ? (
          <AlertDialogDescription role="alert" className="text-destructive">
            {refused}
          </AlertDialogDescription>
        ) : (
          <AlertDialogDescription>{preview?.status === "ok" ? t("body") : t("checking")}</AlertDialogDescription>
        )}
      </AlertDialogHeader>
      {!refused && preview?.status === "ok" && (
        <div className="flex flex-col gap-2 text-sm" data-testid="leave-outcome">
          {affected === 0 ? (
            <p>{t("noBookings")}</p>
          ) : (
            <>
              {preview.reassigned > 0 && <p>{t("reassigned", { count: preview.reassigned })}</p>}
              {preview.cancelled > 0 && <p className="font-medium">{t("cancelled", { count: preview.cancelled })}</p>}
            </>
          )}
        </div>
      )}
      <AlertDialogFooter>
        <AlertDialogCancel type="button">{t("stay")}</AlertDialogCancel>
        {preview?.status === "ok" && !refused && (
          <Button type="submit" variant="destructive" disabled={pending}>
            {t("confirm")}
          </Button>
        )}
      </AlertDialogFooter>
    </form>
  );
}
