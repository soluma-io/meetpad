"use client";

import { Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { usePathname, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { SectionAdd } from "@/components/config-page";
import { cn } from "@/lib/cn";
import { RowMenu } from "@/components/overflow-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { isTimed } from "../schemas";
import type { KnownDefaults } from "../schemas";
import { type WorkflowItem, type WorkflowScope, workflowActions, WorkflowSheet } from "./workflow-sheet";

export type { WorkflowItem, WorkflowScope };

type SummaryT = ReturnType<typeof useTranslations<"automation.workflows.summary">>;

/** "Email attendees 1 d before the start": the line under a workflow's name. */
function describe(w: WorkflowItem, t: SummaryT): string {
  const hours = w.offsetMinutes >= 60 && w.offsetMinutes % 60 === 0;
  const offset = hours ? t("hours", { hours: w.offsetMinutes / 60 }) : t("minutes", { minutes: w.offsetMinutes });
  const when = isTimed(w.trigger) ? t(w.trigger === "before_start" ? "before" : "after", { offset }) : t(`when.${w.trigger}`);
  return t("line", { recipient: t(`recipient.${w.recipient}`), when });
}

/**
 * Email workflows of one event type (NTF-005/006) or of a team (NTF-007): a list whose rows open
 * the workflow's sheet (`?workflow=<id>`, `?workflow=new`). The on/off state is a switch at the row's end.
 * A workflow here sends email only: the sheet offers no other step, so nobody adds a webhook step
 * from it (webhook steps are an admin's integration, refused on the server for anyone else).
 */
export function WorkflowsPanel({ scope, workflows, defaults, newInTopBar = false, inEditor = false }: {
  scope: WorkflowScope;
  /** Every first subject and message in every language (`knownDefaults`), so a new one's untouched text follows When. */
  defaults?: KnownDefaults;
  /** The event type editor's Workflows section: its heading is the section's. */
  inEditor?: boolean;
  workflows: WorkflowItem[];
  /** The page's top bar holds New workflow (the team page), so the list draws no button of its own. */
  newInTopBar?: boolean;
}) {
  const t = useTranslations("automation.workflows.panel");
  const summary = useTranslations("automation.workflows.summary");
  const [busy, startTransition] = useTransition();
  const pathname = usePathname();
  const search = useSearchParams();
  const actions = workflowActions(scope);
  const open = search.get("workflow");
  const closeParams = new URLSearchParams(search);
  closeParams.delete("workflow");
  const closeHref = closeParams.size ? `${pathname}?${closeParams}` : pathname;
  const hrefFor = (value: string) => {
    const params = new URLSearchParams(search);
    params.set("workflow", value);
    return `${pathname}?${params}`;
  };
  const current = open && open !== "new" ? (workflows.find((w) => w.id === open) ?? null) : null;

  return (
    <section aria-labelledby="workflows-title" className={cn("flex flex-col", inEditor ? "gap-1" : "gap-2")}>
      {/* The section's add button ends its heading's line (docs/04-development/ui-shell.md). In the
          editor the line keeps the heading's height from 600 px, so the heading sits where every section's
          does; on a phone the button is 40 high, and the line grows to it so the button never covers the
          description under it (as in every ConfigSection). */}
      <div data-section-head className={cn("flex min-w-0 items-center justify-between gap-3", inEditor && "medium:h-6")}>
        <h2 id="workflows-title" className={inEditor ? "text-base font-semibold" : "text-sm font-semibold"}>
          {t("title")}
        </h2>
        {!newInTopBar && <SectionAdd href={hrefFor("new")} label={t("newWorkflow")} scroll={false} />}
      </div>
      <p className="text-sm text-muted-foreground">{scope.kind === "team" ? t("introTeam") : t("introEventType")}</p>
      {workflows.length === 0 && (
        <p className={cn("text-sm text-muted-foreground", inEditor ? "pt-3" : "pt-1")}>{scope.kind === "team" ? t("emptyTeam") : t("emptyEventType")}</p>
      )}
      {workflows.length > 0 && (
        <ul className={cn("flex flex-col", inEditor && "pt-1")}>
          {workflows.map((w) => (
            <li key={w.id} className="flex min-h-14 items-center gap-3 border-b border-border px-2">
              <Link href={hrefFor(w.id)} scroll={false} className="flex min-w-0 flex-1 flex-col py-2 hover:underline">
                <span className="truncate text-sm font-medium">{w.name}</span>
                <span className="truncate text-xs text-muted-foreground">{describe(w, summary)}</span>
              </Link>
              <Switch
                checked={w.enabled}
                disabled={busy}
                aria-label={t("switchLabel", { name: w.name })}
                onCheckedChange={(on) => startTransition(() => actions.toggle(scope.id, w.id, on))}
              />
              <RowMenu label={w.name}>
                <DropdownMenuItem asChild>
                  <Link href={hrefFor(w.id)} scroll={false}>
                    <Pencil aria-hidden />
                    {t("edit")}
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  disabled={busy}
                  onSelect={() => startTransition(() => actions.remove(scope.id, w.id))}
                >
                  <Trash2 aria-hidden />
                  {t("delete")}
                </DropdownMenuItem>
              </RowMenu>
            </li>
          ))}
        </ul>
      )}
      {(open === "new" || current) && <WorkflowSheet scope={scope} workflow={current} closeHref={closeHref} defaults={defaults} />}
    </section>
  );
}
