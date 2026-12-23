"use client";

import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { CommandButton } from "@/components/shell/command-menu";
import { DrawerLink } from "@/components/shell/drawer-link";
import { NAV_ICONS } from "@/components/shell/nav-icons";
import { useShell } from "@/components/shell/shell-provider";
import { cn } from "@/lib/cn";
import { isEditorPath } from "@/features/event-types/editor/sections";
import { sectionAt } from "@/features/settings/sections";
import { inSettings, isCurrent, type NavNode } from "../nav";

/**
 * One sidebar row (layout standard A2): 28 px (44 on a touch screen), 13 px in from both edges, a 14 px
 * line icon, a 14 px label (semibold when current), the count 12 px bold on the right. The current row
 * has a white fill and the warm bar on its left edge. In the 64 px rail only the icon shows; the label
 * stays as the link's name and its tooltip.
 */
export function NavRow({ node, current }: { node: NavNode; current: boolean }) {
  const { setNavOpen } = useShell();
  const Icon = NAV_ICONS[node.icon];
  return (
    <Link
      href={node.href}
      data-shell="nav-item"
      aria-current={current ? "page" : undefined}
      title={node.label}
      onClick={() => setNavOpen(false)}
      className={cn(
        "relative mx-2 flex h-7 items-center gap-2.5 rounded-md px-[5px] text-[14px] hover:bg-white/60 dark:hover:bg-white/5",
        "pointer-coarse:h-11 pointer-coarse:text-[15px]",
        "group-data-[rail]/panel:wide:max-full:justify-center",
        current && "bg-white font-semibold shadow-[0_0_0_1px_var(--sidebar-border)] dark:bg-white/10",
      )}
    >
      {current && <span aria-hidden className="absolute inset-y-1 left-0 w-[3px] rounded-full bg-gradient-to-b from-[var(--nav-mark-from)] to-[var(--nav-mark-to)]" />}
      <Icon data-icon={node.icon} className="size-3.5 shrink-0 text-muted-foreground pointer-coarse:size-4" strokeWidth={1.75} aria-hidden />
      <span className="flex-1 truncate group-data-[rail]/panel:wide:max-full:sr-only">{node.label}</span>
      {node.alert && (
        <span data-shell="nav-alert" className="size-1.5 shrink-0 rounded-full bg-destructive group-data-[rail]/panel:wide:max-full:absolute group-data-[rail]/panel:wide:max-full:top-1 group-data-[rail]/panel:wide:max-full:right-1">
          <span className="sr-only"> {node.alert}</span>
        </span>
      )}
      {node.count !== undefined && (
        <span className="text-xs font-bold tabular-nums group-data-[rail]/panel:wide:max-full:absolute group-data-[rail]/panel:wide:max-full:top-0 group-data-[rail]/panel:wide:max-full:right-1 group-data-[rail]/panel:wide:max-full:text-[10px] pointer-coarse:text-[13px]">
          {node.count}
          {node.countLabel && <span className="sr-only"> {node.countLabel}</span>}
        </span>
      )}
    </Link>
  );
}

/** A Settings group: its name over its sections (the name is spoken only in the 64 px rail). */
export type SettingsNavGroup = { id: string; label: string; nodes: NavNode[] };
/** The Settings nav: its groups, and Help pinned at the foot. */
export type SettingsNav = { label: string; groups: SettingsNavGroup[]; foot: NavNode };

/**
 * The sidebar's body. In the app: A1, the places (A2) and Settings pinned at the foot (A3). Inside
 * Settings the sidebar becomes the Settings nav: a "Back to <app>" row takes A1's place, the sections
 * follow in their groups, and Help is pinned at the foot. An event type's editor takes it over the
 * same way with its own nav (`editorNav`, the layout's `@nav` slot). Never a second nav column beside
 * the page. Both the app's nav and the Settings nav start with "Go to…", which opens the command menu.
 */
export function PanelBody({ head, nodes, settingsNode, settingsNav, editorNav, mainLabel, backLabel }: {
  head: ReactNode;
  nodes: NavNode[];
  settingsNode: NavNode;
  settingsNav: SettingsNav;
  /** The editor's nav; shown only on an editor's address (a slot keeps its last page after a soft navigation away). */
  editorNav?: ReactNode;
  mainLabel: string;
  backLabel: string;
}) {
  const pathname = usePathname();
  if (editorNav && isEditorPath(pathname)) return editorNav;
  if (inSettings(pathname)) {
    const current = sectionAt(pathname);
    return (
      <>
        <div data-shell="panel-head" className="flex h-[var(--shell-bar)] shrink-0 items-center border-b border-sidebar-border px-2">
          <DrawerLink
            href="/home"
            data-shell="back-to-app"
            title={backLabel}
            className="flex h-7 min-w-0 flex-1 items-center gap-2.5 rounded-md px-[5px] text-[14px] font-medium hover:bg-white/60 pointer-coarse:h-11 pointer-coarse:text-[15px] dark:hover:bg-white/5 group-data-[rail]/panel:wide:max-full:justify-center"
          >
            <ChevronLeft className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            <span className="truncate group-data-[rail]/panel:wide:max-full:sr-only">{backLabel}</span>
          </DrawerLink>
        </div>
        <nav data-shell="nav" data-nav="settings" aria-label={settingsNav.label} className="min-h-0 flex-1 overflow-y-auto py-2">
          <CommandButton />
          {settingsNav.groups.map((group) => (
            <div key={group.id} role="group" aria-labelledby={`settings-group-${group.id}`} className="flex flex-col gap-px pb-3">
              <h2
                id={`settings-group-${group.id}`}
                className={cn(
                  "px-[21px] pt-1 pb-1 text-xs font-medium text-muted-foreground group-data-[rail]/panel:wide:max-full:sr-only",
                  settingsNav.groups.length < 2 && "sr-only",
                )}
              >
                {group.label}
              </h2>
              {group.nodes.map((node) => (
                <NavRow key={node.href} node={node} current={sectionAt(node.href) === current} />
              ))}
            </div>
          ))}
        </nav>
        <div data-shell="panel-foot" className="shrink-0 border-t border-sidebar-border py-2">
          <NavRow node={settingsNav.foot} current={sectionAt(settingsNav.foot.href) === current} />
        </div>
      </>
    );
  }
  return (
    <>
      {head}
      <nav data-shell="nav" data-nav="app" aria-label={mainLabel} className="min-h-0 flex-1 overflow-y-auto py-2">
        <CommandButton />
        <AppNav nodes={nodes} />
      </nav>
      <div data-shell="panel-foot" className="shrink-0 border-t border-sidebar-border py-2">
        <SettingsRow node={settingsNode} />
      </div>
    </>
  );
}

/** A2: the places, one flat list. */
export function AppNav({ nodes }: { nodes: NavNode[] }) {
  const pathname = usePathname();
  return (
    <div className="flex flex-col gap-px">
      {nodes.map((node) => (
        <NavRow key={node.href} node={node} current={isCurrent(node, { pathname })} />
      ))}
    </div>
  );
}

/** A3: Settings, sized like the places. */
export function SettingsRow({ node }: { node: NavNode }) {
  const pathname = usePathname();
  return <NavRow node={node} current={isCurrent(node, { pathname })} />;
}
