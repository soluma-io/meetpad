"use client";

import { Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useRef } from "react";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { type CommandGroup as Group, type CommandItem as Item, commandScore } from "@/features/dashboard/commands";
import { leaveOr } from "./leave-guard";
import { NAV_ICONS } from "./nav-icons";
import { useApple } from "./platform";
import { useShell } from "./shell-provider";

export type CommandLabels = { title: string; description: string; placeholder: string; empty: string };

/** An element focus can go back to: still on the page and drawn. */
const canFocus = (el: Element | null): el is HTMLElement => el instanceof HTMLElement && el.isConnected && el.getClientRects().length > 0;

/**
 * The command menu: every place this person can go and everything they can make, found by typing. The
 * list comes from the server (buildCommands). ⌘K or Ctrl K opens it (ShellShortcuts), and so does the
 * sidebar's "Go to…". Enter or a click goes there; Escape closes only the menu and puts focus back
 * where it was.
 */
export function CommandMenu({ groups, labels }: { groups: Group[]; labels: CommandLabels }) {
  const router = useRouter();
  const { commandOpen, setCommandOpen, setNavOpen } = useShell();
  // The menu has no trigger of its own (the key opens it from anywhere), so it keeps where focus was.
  const before = useRef<Element | null>(null);
  return (
    <CommandDialog
      open={commandOpen}
      onOpenChange={setCommandOpen}
      title={labels.title}
      description={labels.description}
      className="top-[15svh] max-medium:top-2 max-medium:max-w-[calc(100%-1rem)] sm:max-w-lg"
      onOpenAutoFocus={() => {
        before.current = document.activeElement;
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        // Opened from the drawer, which is closed by now: back to the button that opens the drawer.
        const back = canFocus(before.current) ? before.current : document.querySelector("[data-shell=menu-button]");
        if (canFocus(back)) back.focus();
      }}
    >
      <CommandSearch
        groups={groups}
        labels={labels}
        onPick={(item) => {
          setCommandOpen(false);
          setNavOpen(false);
          // Off a page with unsaved changes it asks first, like a link.
          leaveOr(item.href, () => router.push(item.href));
        }}
      />
    </CommandDialog>
  );
}

/** The menu's inside: the search and the rows it finds, by group. */
export function CommandSearch({ groups, labels, onPick }: { groups: Group[]; labels: CommandLabels; onPick: (item: Item) => void }) {
  return (
    <Command
      label={labels.title}
      // Its Ctrl K would move up a row; here Ctrl K closes the menu (the arrow keys move).
      vimBindings={false}
      // A row's value is its id (two teams may share a name); its words are in the keywords.
      filter={(_id, search, [label = "", ...keywords] = []) => commandScore(search, label, keywords)}
    >
      <CommandInput placeholder={labels.placeholder} className="pointer-coarse:text-base" />
      <CommandList label={labels.title} className="mt-1 max-h-[min(24rem,60svh)] max-medium:max-h-[60svh]">
        <CommandEmpty>{labels.empty}</CommandEmpty>
        {groups.map((group) => (
          <CommandGroup key={`${group.id}:${group.label}`} heading={group.label}>
            {group.items.map((item) => {
              const Icon = NAV_ICONS[item.icon];
              return (
                <CommandItem
                  key={item.id}
                  value={item.id}
                  keywords={[item.label, ...(item.keywords ? [item.keywords] : [])]}
                  onSelect={() => onPick(item)}
                  className="max-medium:h-11 pointer-coarse:h-11"
                >
                  <Icon className="text-muted-foreground" strokeWidth={1.75} aria-hidden />
                  <span className="truncate">{item.label}</span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  );
}

/**
 * "Go to…", the first row of the app's nav and of the Settings nav: it opens the command menu. Sized
 * like the places but a button, never a place: it is not lit and has no address. In the 64 px rail only
 * its glyph shows.
 */
export function CommandButton() {
  const t = useTranslations("shell.commands");
  const { setCommandOpen, setNavOpen } = useShell();
  const apple = useApple();
  return (
    <button
      type="button"
      data-shell="command-button"
      title={t("button")}
      aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K Control+K"
      onClick={() => {
        setNavOpen(false);
        setCommandOpen(true);
      }}
      className="mx-2 mb-2 flex h-7 w-[calc(100%-1rem)] items-center gap-2.5 rounded-md px-[5px] text-left text-[14px] text-muted-foreground hover:bg-white/60 pointer-coarse:h-11 pointer-coarse:text-[15px] dark:hover:bg-white/5 group-data-[rail]/panel:wide:max-full:justify-center"
    >
      <Search className="size-3.5 shrink-0 pointer-coarse:size-4" strokeWidth={1.75} aria-hidden />
      <span className="flex-1 truncate group-data-[rail]/panel:wide:max-full:sr-only">{t("button")}</span>
      <Kbd aria-hidden className="border-sidebar-border group-data-[rail]/panel:wide:max-full:hidden pointer-coarse:hidden">{apple ? "⌘K" : t("shortcutCtrl")}</Kbd>
    </button>
  );
}
