"use client";

import { ArrowDown, ArrowUp, Code2, Copy, CopyPlus, ExternalLink, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useOptimistic, useState, useTransition } from "react";
import { LockedReason } from "@/components/locked-reason";
import { RowMenu, TopBarMenu } from "@/components/overflow-menu";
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
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import {
  deleteEventTypeAction,
  duplicateEventTypeAction,
  moveEventTypeAction,
  toggleEventTypeAction,
} from "../server/actions";

/** The row's on/off switch: flips at once, then the server action confirms it. */
export function EventTypeSwitch({ id, title, enabled }: { id: string; title: string; enabled: boolean }) {
  const [optimistic, setOptimistic] = useOptimistic(enabled);
  const [pending, startTransition] = useTransition();
  const t = useTranslations("eventTypes.rowActions");
  return (
    <span className="flex h-7 items-center">
      <Switch
        checked={optimistic}
        disabled={pending}
        aria-label={t("switchLabel", { title })}
        onCheckedChange={(checked) =>
          startTransition(async () => {
            setOptimistic(checked);
            await toggleEventTypeAction(id, checked);
          })
        }
      />
    </span>
  );
}

/**
 * The Event types top bar's ⋮ (the person's booking page, under its own heading): Copy link (the
 * page's address, said in full), Preview page in a new tab, and Embed (the Embed sheet for the
 * whole page). Only for someone with a username: without one there is no page yet. "Link copied"
 * is spoken after the menu closes.
 */
export function BookingPageMenu({ pageUrl, previewHref, embedHref }: { pageUrl: string; previewHref: string; embedHref: string }) {
  const t = useTranslations("eventTypes.list");
  const [copied, setCopied] = useState(false);
  return (
    <>
      <TopBarMenu>
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t("bookingPage")}</DropdownMenuLabel>
        <DropdownMenuItem
          onSelect={async () => {
            try {
              await navigator.clipboard.writeText(pageUrl);
              setCopied(true);
            } catch {
              // Clipboard access denied (insecure context or permissions): nothing to confirm.
            }
          }}
        >
          <Copy aria-hidden />
          <span className="min-w-0 break-words">{t("copyLink", { url: pageUrl.replace(/^https?:\/\//, "") })}</span>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href={previewHref} target="_blank" rel="noopener">
            <ExternalLink aria-hidden />
            {t("previewPage")}
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href={embedHref} scroll={false}>
            <Code2 aria-hidden />
            {t("embed")}
          </Link>
        </DropdownMenuItem>
      </TopBarMenu>
      <span className="sr-only" aria-live="polite">
        {copied ? t("linkCopied") : ""}
      </span>
    </>
  );
}

/**
 * Duplicate and Delete of a team's managed copy, for its owner who doesn't run the team: drawn off,
 * then one line that says why and who can (the server refuses both as well).
 */
export function ManagedCopyItems({ id, team }: { id: string; team: string }) {
  const t = useTranslations("eventTypes.rowActions");
  const why = `managed-copy-${id}`;
  return (
    <>
      <DropdownMenuItem disabled data-locked="" aria-describedby={why}>
        <CopyPlus aria-hidden />
        {t("duplicate")}
      </DropdownMenuItem>
      <DropdownMenuItem disabled data-locked="" aria-describedby={why}>
        <Trash2 aria-hidden />
        {t("delete")}
      </DropdownMenuItem>
      <LockedReason id={why} role="none" className="max-w-56 px-2 pb-1.5">
        {t("managedCopy", { team })}
      </LockedReason>
    </>
  );
}

/** The row's ⋮: copy link, edit, embed, duplicate, reorder, delete (with confirmation). */
export function EventTypeRowMenu({
  id,
  title,
  url,
  canEmbed,
  first,
  last,
  lockedBy,
}: {
  id: string;
  title: string;
  url: string | null;
  /** False hides "Embed" (no username yet). */
  canEmbed: boolean;
  first: boolean;
  last: boolean;
  /** A team's managed copy this person may not delete or duplicate: the team's name. */
  lockedBy: string | null;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const t = useTranslations("eventTypes.rowActions");
  const pathname = usePathname();
  const search = useSearchParams();
  const run = (action: () => Promise<void>) => startTransition(action);
  const embedParams = new URLSearchParams(search);
  embedParams.set("embed", `eventType:${id}`);
  embedParams.delete("embedTab");

  return (
    <>
      <RowMenu label={title}>
        {url && (
          <DropdownMenuItem
            onSelect={async () => {
              try {
                await navigator.clipboard.writeText(url);
              } catch {
                // Clipboard access denied (insecure context or permissions): nothing to confirm.
              }
            }}
          >
            <Copy aria-hidden />
            {t("copyLink")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <Link href={`/event-types/${id}`}>
            <Pencil aria-hidden />
            {t("edit")}
          </Link>
        </DropdownMenuItem>
        {canEmbed && (
          <DropdownMenuItem asChild>
            <Link href={`${pathname}?${embedParams}`} scroll={false}>
              <Code2 aria-hidden />
              {t("embed")}
            </Link>
          </DropdownMenuItem>
        )}
        {lockedBy == null && (
          <DropdownMenuItem disabled={pending} onSelect={() => run(() => duplicateEventTypeAction(id))}>
            <CopyPlus aria-hidden />
            {t("duplicate")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem disabled={first || pending} onSelect={() => run(() => moveEventTypeAction(id, "up"))}>
          <ArrowUp aria-hidden />
          {t("moveUp")}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={last || pending} onSelect={() => run(() => moveEventTypeAction(id, "down"))}>
          <ArrowDown aria-hidden />
          {t("moveDown")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {lockedBy != null ? (
          <ManagedCopyItems id={id} team={lockedBy} />
        ) : (
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>
            <Trash2 aria-hidden />
            {t("delete")}
          </DropdownMenuItem>
        )}
      </RowMenu>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteTitle", { title })}</AlertDialogTitle>
            <AlertDialogDescription>{t("deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => run(() => deleteEventTypeAction(id))}>
              {t("deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
