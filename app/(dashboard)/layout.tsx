import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { CommandMenu } from "@/components/shell/command-menu";
import { LeaveGuard } from "@/components/shell/leave-guard";
import { Panel } from "@/components/shell/panel";
import { PanelDrawer } from "@/components/shell/panel-drawer";
import { ShellProvider } from "@/components/shell/shell-provider";
import { ShellShortcuts } from "@/components/shell/shell-shortcuts";
import { SourceFooter } from "@/components/source-footer";
import { getDb } from "@/db/client";
import { getInstanceSettings } from "@/features/instance/server/service";
import { EditorNavProvider } from "@/features/event-types/editor/nav-state";
import { firstTeamNames } from "@/features/admin-teams/server/list";
import { buildCommands, MAX_TEAMS } from "@/features/dashboard/commands";
import { ThemeSync } from "@/features/dashboard/components/theme-sync";
import { buildNav, settingsNode } from "@/features/dashboard/nav";
import { loadHostedAccount } from "@/features/hosted/server/account";
import { SETTINGS_FOOT, settingsGroups } from "@/features/settings/sections";
import { calendarsToReconnect } from "@/features/calendars/server/reconnect";
import { ImpersonationBannerSlot } from "@/features/impersonation/components/impersonation-banner-slot";
import { TrialBannerSlot } from "@/features/hosted/components/trial-banner-slot";
import { countHostBookings } from "@/features/bookings/server/service";
import { getProfile } from "@/features/settings/server/service";
import { listMyTeams } from "@/features/teams/server/service";
import { requireUser } from "@/lib/auth/session";
import { requestTime } from "@/lib/clock";
import { DASHBOARD_NAMESPACES } from "@/lib/i18n/config";
import { I18nProvider } from "@/lib/i18n/provider";

/** `nav`: the `@nav` slot, the event type editor's own nav on an editor's address (nothing elsewhere). */
export default async function DashboardLayout({ children, nav }: { children: ReactNode; nav: ReactNode }) {
  const user = await requireUser();
  const db = getDb();
  const isAdmin = user.role === "admin";
  const [profile, toReconnect, counts, teams, everyTeam, settings, hosted, navText, settingsText, commandText] = await Promise.all([
    getProfile(db, user.id),
    calendarsToReconnect(user.id),
    countHostBookings(db, user.id, { now: requestTime() }),
    // An admin sees Teams (every team) whatever they manage.
    isAdmin ? [] : listMyTeams(db, user.id),
    // The command menu names an admin's teams, the first ones by name.
    isAdmin ? firstTeamNames(db, MAX_TEAMS) : [],
    getInstanceSettings(db),
    // Settings > Billing is there only for an organization that signed itself up (ADR-0024).
    isAdmin ? loadHostedAccount(db) : null,
    getTranslations("shell.nav"),
    getTranslations("settings.nav"),
    getTranslations("shell.commands"),
  ]);
  const nodes = buildNav(
    { needs: { toConfirm: counts.unconfirmed, calendarsToReconnect: toReconnect }, managesTeam: teams.some((team) => team.isManager), isAdmin },
    navText,
  );
  // Inside Settings the sidebar is the Settings nav: the sections this person can open, by group, and Help at its foot.
  const settingsNav = {
    label: settingsText("label"),
    groups: settingsGroups(isAdmin, { billing: hosted !== null }).map((group) => ({
      id: group.id,
      label: settingsText(`groups.${group.id}`),
      nodes: group.sections.map((s) => ({ href: s.href, label: settingsText(`sections.${s.id}`), icon: s.id })),
    })),
    foot: { href: SETTINGS_FOOT.href, label: settingsText(`sections.${SETTINGS_FOOT.id}`), icon: SETTINGS_FOOT.id },
  };
  // Everything this person can go to or make, from the same lists as the sidebar.
  const commands = buildCommands(
    {
      places: nodes,
      settings: settingsNav.groups,
      foot: settingsNav.foot,
      teams: (isAdmin ? everyTeam : teams.filter((team) => team.isManager)).map(({ id, name }) => ({ id, name })),
      isAdmin,
    },
    { word: commandText, section: (section) => commandText("section", { section }) },
  );
  const panelProps = {
    nodes, settingsNode: settingsNode(navText), settingsNav, editorNav: nav, settings, account: { name: user.name, image: user.image ?? null },
  };

  return (
    <I18nProvider namespaces={DASHBOARD_NAMESPACES}>
    <ShellProvider>
    <EditorNavProvider>
      {/* App shell: one screen tall; the sidebar stays put and only the main view scrolls. From 1280 px a page
          with a side panel gets room for it (the panel pushes): the fixed panel covers this right padding. */}
      <div className="relative flex h-svh overflow-hidden full:has-[[data-shell=sheet]]:pr-[var(--shell-sheet)]">
        <ThemeSync theme={profile?.theme ?? "system"} />
        <ShellShortcuts />
        {/* Leaving a page with unsaved changes asks first, the same way for every way off it. */}
        <LeaveGuard />
        <CommandMenu
          groups={commands}
          labels={{ title: commandText("title"), description: commandText("description"), placeholder: commandText("placeholder"), empty: commandText("empty") }}
        />
        <div className="hidden wide:flex">
          <Panel {...panelProps} rail />
        </div>
        <PanelDrawer>
          <Panel {...panelProps} />
        </PanelDrawer>
        {/* `relative` makes this scroller the containing block of absolutely positioned descendants
            (Radix renders its hidden form inputs that way); otherwise they escape the scroll box,
            stretch the document and the whole window scrolls past the shell. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* ADM-016: while an admin is signed in as this member; stays put above the scrolling view. */}
          <ImpersonationBannerSlot />
          <TrialBannerSlot user={user} />
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
            <main data-shell="main" className="flex flex-1 flex-col">
              {children}
            </main>
            <SourceFooter />
          </div>
        </div>
      </div>
    </EditorNavProvider>
    </ShellProvider>
    </I18nProvider>
  );
}
