"use client";

import { CalendarOff } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { unstable_rethrow, useRouter } from "next/navigation";
import { type MouseEvent, useState, useTransition } from "react";
import { RowMenu } from "@/components/overflow-menu";
import { EmptyState } from "@/components/shell/empty-state";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { TIME_OFF_PATH } from "../days";
import type { OooForm } from "../schemas";
import { deleteOooAction } from "../server/actions";

export type TimeOffEntry = {
  id: string;
  /** Both ends included, in the person's time zone. */
  startDate: string;
  endDate: string;
  /** The days as the person reads them ("Mon, Jan 4, 2027"). */
  dates: string;
  reason: OooForm["reason"];
  notes: string | null;
  /** A teammate named through the API; the page shows and keeps it, can take it off, and does not offer it. */
  forwardToUserId: string | null;
  forwardToName: string | null;
};

/** Deletes the entry; the answer is why it is still there, if it is. */
export async function removeEntry(
  id: string,
  remove: typeof deleteOooAction,
  text: { offline: string; serverText: (text: string | undefined) => string | undefined },
): Promise<string | undefined> {
  const data = new FormData();
  data.set("id", id);
  try {
    const result = await remove(idle, data);
    return result.status === "error" ? text.serverText(result.message) : undefined;
  } catch (error) {
    unstable_rethrow(error); // the server sent the person elsewhere (signed out, or viewing only)
    return text.offline;
  }
}

/** An entry's Delete: asks first; a refusal stays in the dialog. */
function DeleteDialog({ entry, open, onOpenChange }: { entry: TimeOffEntry; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("availability.timeOff.remove");
  const offline = useTranslations("ui.saveFooter")("offline");
  const serverText = useServerText();
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const remove = (event: MouseEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const refused = await removeEntry(entry.id, deleteOooAction, { offline, serverText });
      setError(refused);
      if (refused) return;
      onOpenChange(false);
      router.refresh();
    });
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        setError(undefined);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title", { dates: entry.dates })}</AlertDialogTitle>
          <AlertDialogDescription className={error ? "text-destructive" : undefined}>{error ?? t("body")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="h-8 rounded-md">{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction className="h-8 rounded-md" onClick={remove} disabled={pending}>
            {pending && <Spinner />}
            {t("confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function EntryRow({ entry }: { entry: TimeOffEntry }) {
  const t = useTranslations("availability.timeOff");
  const [confirming, setConfirming] = useState(false);
  const details = [t(`reasons.${entry.reason}`), entry.notes, entry.forwardToName && t("forwardedTo", { name: entry.forwardToName })];
  return (
    <li data-testid="time-off-row" className="flex min-h-[52px] items-start gap-3 border-b border-border px-2 py-2">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">{entry.dates}</span>
        <span className="text-[13px] break-words text-muted-foreground">{details.filter(Boolean).join(" · ")}</span>
      </span>
      <span data-row-menu className="shrink-0">
        <RowMenu label={entry.dates}>
          <DropdownMenuItem asChild>
            <Link href={`${TIME_OFF_PATH}?entry=${encodeURIComponent(entry.id)}`} scroll={false}>
              {t("edit")}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>
            {t("delete")}
          </DropdownMenuItem>
        </RowMenu>
      </span>
      <DeleteDialog entry={entry} open={confirming} onOpenChange={setConfirming} />
    </li>
  );
}

/** The person's days away that have not ended, soonest first: the days over the reason and the note, whole at every width. */
export function TimeOffList({ entries }: { entries: readonly TimeOffEntry[] }) {
  const t = useTranslations("availability.timeOff");
  if (entries.length === 0) {
    return (
      <EmptyState icon={CalendarOff} title={t("emptyTitle")}>
        {t("emptyBody")}
      </EmptyState>
    );
  }
  return (
    <ul aria-label={t("daysTitle")} className="flex flex-col border-t border-border">
      {entries.map((entry) => (
        <EntryRow key={entry.id} entry={entry} />
      ))}
    </ul>
  );
}
