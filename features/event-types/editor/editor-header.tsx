"use client";

import { Code2, Copy, CopyPlus, ExternalLink, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { TopBarMenu } from "@/components/overflow-menu";
import { leaveOr } from "@/components/shell/leave-guard";
import { type Crumb, PageHeader } from "@/components/page-header";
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
} from "@/components/ui/alert-dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { type ActionState, idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { ManagedCopyItems } from "../components/event-type-row-actions";
import { useEditorState } from "./state";

/** Hidden (EVT-001): off the public profile, still bookable by its link. Saved with the rest. */
function HiddenSwitch() {
  const { form, set } = useEditorState();
  const t = useTranslations("eventTypes.editor");
  return (
    // Its name shows at every width (a phone too): a bare switch in the top bar says nothing about what it turns on.
    <div className="flex shrink-0 items-center gap-2">
      <Label htmlFor="editor-hidden" className="text-sm font-normal text-muted-foreground max-medium:text-xs">
        {t("hidden")}
      </Label>
      <Switch id="editor-hidden" checked={form.hidden} onCheckedChange={(hidden) => set({ hidden })} />
    </div>
  );
}

/**
 * The editor's ⋮ (layout standard: secondary actions in the top bar's menu): preview the booking
 * page, embed it, copy its link, duplicate, and delete after a confirmation.
 */
export function EditorMenu({ title, previewUrl, copyUrl, embedTarget, duplicate, remove, lockedBy }: {
  title: string;
  previewUrl: string | null;
  copyUrl: string | null;
  /** The `embed` query value that opens the Embed sheet on this page; null hides the item. */
  embedTarget: string | null;
  duplicate?: () => Promise<void>;
  /** A server action; a team's takes the previous state, a personal one's takes nothing. An error state is shown in the dialog. */
  remove: (prev: ActionState) => Promise<ActionState | void>;
  /** A team's managed copy this person may not delete or duplicate: the team's name (both drawn off, with why). */
  lockedBy?: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const t = useTranslations("eventTypes");
  const st = useServerText();
  const embedParams = new URLSearchParams(search);
  embedParams.delete("embedTab");
  // The Embed sheet replaces any sheet already open on the page, so two never stack.
  embedParams.delete("workflow");
  embedParams.delete("link");
  if (embedTarget) embedParams.set("embed", embedTarget);

  return (
    <>
      <TopBarMenu>
        {previewUrl && (
          <DropdownMenuItem asChild>
            <a href={previewUrl} target="_blank" rel="noopener">
              <ExternalLink aria-hidden />
              {t("editor.previewPage")}
            </a>
          </DropdownMenuItem>
        )}
        {copyUrl && (
          <DropdownMenuItem
            onSelect={async () => {
              try {
                await navigator.clipboard.writeText(copyUrl);
              } catch {
                // Clipboard access denied (insecure context or permissions): nothing to confirm.
              }
            }}
          >
            <Copy aria-hidden />
            {t("editor.copyLink")}
          </DropdownMenuItem>
        )}
        {embedTarget && (
          <DropdownMenuItem asChild>
            <Link href={`${pathname}?${embedParams}`} scroll={false}>
              <Code2 aria-hidden />
              {t("editor.embed")}
            </Link>
          </DropdownMenuItem>
        )}
        {duplicate && lockedBy == null && (
          <DropdownMenuItem
            disabled={pending}
            onSelect={() =>
              startTransition(async () => {
                await duplicate();
                // The copy is made from what is saved; going to the list drops what is typed here.
                leaveOr("/event-types", () => router.push("/event-types"));
              })
            }
          >
            <CopyPlus aria-hidden />
            {t("editor.duplicate")}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {lockedBy != null ? (
          <ManagedCopyItems id="editor" team={lockedBy} />
        ) : (
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              setError(null);
              setConfirming(true);
            }}
          >
            <Trash2 aria-hidden />
            {t("editor.delete")}
          </DropdownMenuItem>
        )}
      </TopBarMenu>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("rowActions.deleteTitle", { title })}</AlertDialogTitle>
            <AlertDialogDescription>{t("rowActions.deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("rowActions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={(event) => {
                // Stay open: a refusal (upcoming bookings) shows here, a deletion leaves the page.
                event.preventDefault();
                startTransition(async () => {
                  const result = await remove(idle);
                  if (result && result.status === "error") setError(st(result.message ?? t("rowActions.deleteFailed")));
                });
              }}
            >
              {t("rowActions.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * The editor's top bar: the place and the event type's title on the left; on the right the Hidden
 * switch, then ⋮. Never a Save button: Save is at the foot of the settings column.
 */
export function EditorHeader({ crumbs, status, menu, hiddenSwitch = true }: {
  crumbs: Crumb[];
  /** A quiet word after the title (a team event type's kind: Round robin). */
  status?: string;
  menu: Parameters<typeof EditorMenu>[0];
  /** A managed template has no booking page of its own to hide. */
  hiddenSwitch?: boolean;
}) {
  const { form } = useEditorState();
  // The title as it is being typed (falls back to the saved one while the field is empty).
  const live = crumbs.map((c, i) => (i === crumbs.length - 1 && form.title.trim() ? { ...c, label: form.title } : c));
  return (
    <PageHeader
      crumbs={live}
      status={status}
      actions={
        <>
          {hiddenSwitch && <HiddenSwitch />}
          <EditorMenu {...menu} />
        </>
      }
    />
  );
}
