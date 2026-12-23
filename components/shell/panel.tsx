import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { PanelBody, type SettingsNav } from "@/features/dashboard/components/app-nav";
import type { NavNode } from "@/features/dashboard/nav";
import type { ResolvedSettings } from "@/features/instance/defaults";
import { cn } from "@/lib/cn";
import { type PanelAccount, PanelHead } from "./panel-head";

/**
 * The sidebar (layout standard A): A1 the app and the person's picture, A2 the places, A3 Settings pinned
 * to the bottom under a hairline. Inside Settings it is the Settings nav instead, and in an event type's
 * editor the editor's nav (PanelBody). `rail`: the
 * copy beside the page, which folds to a 64 px column of icons between 1024 and 1279 px; the drawer's copy
 * is always full.
 */
export async function Panel({ nodes, settingsNode, settingsNav, editorNav, account, settings, rail = false }: {
  nodes: NavNode[]; settingsNode: NavNode; settingsNav: SettingsNav;
  /** The event type editor's nav (the dashboard layout's `@nav` slot). */
  editorNav?: ReactNode;
  account: PanelAccount; settings: ResolvedSettings; rail?: boolean;
}) {
  const t = await getTranslations("shell.chrome");
  return (
    <aside
      data-shell="panel"
      data-rail={rail || undefined}
      aria-label={settings.appName}
      className={cn(
        "group/panel flex h-full w-[var(--shell-panel)] shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground",
        rail && "wide:max-full:w-16",
      )}
    >
      <PanelBody
        head={<PanelHead account={account} settings={settings} />}
        nodes={nodes}
        settingsNode={settingsNode}
        settingsNav={settingsNav}
        editorNav={editorNav}
        mainLabel={t("main")}
        backLabel={t("backToApp", { app: settings.appName })}
      />
    </aside>
  );
}
