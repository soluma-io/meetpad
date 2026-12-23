"use client";

import { ChevronLeft, CircleHelp, Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useId, useState } from "react";
import { DrawerLink } from "@/components/shell/drawer-link";
import { useShell } from "@/components/shell/shell-provider";
import { NavRow } from "@/features/dashboard/components/app-nav";
import { cn } from "@/lib/cn";
import { useEditorNav } from "./nav-state";
import { editorPathAt, type SectionKey } from "./sections";

export type EditorNavSection = { key: SectionKey; label: string; href: string; keywords: string };
export type EditorNavGroup = { id: string; label: string; sections: EditorNavSection[] };

/** Lower case without accents, so "Überschrift" matches "uberschrift". */
const fold = (text: string) => text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** The sections a search finds: every word of it in the section's name or the names of its fields. */
export function matchSections(groups: EditorNavGroup[], query: string): EditorNavGroup[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return groups;
  return groups
    .map((g) => ({ ...g, sections: g.sections.filter((s) => words.every((w) => fold(`${s.label} ${s.keywords}`).includes(w))) }))
    .filter((g) => g.sections.length > 0);
}

/**
 * The editor's sidebar (it replaces the app's, as Settings' does): "Back" to where the event type is
 * listed, a search over the sections and their fields, the sections by group, Help at the foot. The
 * row of the section shown is current; a section holding a field with an error has a red dot. In the
 * 64 px rail only the icons show.
 */
export function EditorNav({ label, back, groups, help, text }: {
  label: string;
  back: { href: string; label: string };
  groups: EditorNavGroup[];
  help: { href: string; label: string };
  text: { search: string; noMatch: string; hasErrors: string };
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { setNavOpen } = useShell();
  const { invalid } = useEditorNav();
  const [query, setQuery] = useState("");
  const searchId = useId();
  const current = editorPathAt(pathname)?.section;
  const shown = matchSections(groups, query);

  return (
    <>
      <div data-shell="panel-head" className="flex h-[var(--shell-bar)] shrink-0 items-center border-b border-sidebar-border px-2">
        <DrawerLink
          href={back.href}
          data-shell="back-to-app"
          title={back.label}
          className="flex h-7 min-w-0 flex-1 items-center gap-2.5 rounded-md px-[5px] text-[14px] font-medium hover:bg-white/60 pointer-coarse:h-11 pointer-coarse:text-[15px] dark:hover:bg-white/5 group-data-[rail]/panel:wide:max-full:justify-center"
        >
          <ChevronLeft className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          <span className="truncate group-data-[rail]/panel:wide:max-full:sr-only">{back.label}</span>
        </DrawerLink>
      </div>
      <div className="shrink-0 px-2 pt-2 group-data-[rail]/panel:wide:max-full:hidden">
        <label htmlFor={searchId} className="sr-only">
          {text.search}
        </label>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            id={searchId}
            type="search"
            data-shell="editor-search"
            value={query}
            placeholder={text.search}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              const first = shown[0]?.sections[0];
              if (e.key === "Enter" && first) {
                e.preventDefault();
                setNavOpen(false);
                router.push(first.href, { scroll: false });
              }
              if (e.key === "Escape") setQuery("");
            }}
            className="h-8 w-full rounded-[7px] border border-sidebar-border bg-white/70 pr-2 pl-8 text-[13px] outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-white pointer-coarse:h-11 pointer-coarse:text-base dark:bg-white/5 dark:focus:bg-white/10"
          />
        </div>
      </div>
      <nav data-shell="nav" data-nav="editor" aria-label={label} className="min-h-0 flex-1 overflow-y-auto py-2">
        {shown.length === 0 && <p className="px-[21px] py-1 text-[13px] text-muted-foreground">{text.noMatch}</p>}
        {shown.map((group) => (
          <div key={group.id} role="group" aria-labelledby={`editor-group-${group.id}`} className="flex flex-col gap-px pb-3">
            <h2
              id={`editor-group-${group.id}`}
              className={cn("px-[21px] pt-1 pb-1 text-xs font-medium text-muted-foreground group-data-[rail]/panel:wide:max-full:sr-only")}
            >
              {group.label}
            </h2>
            {group.sections.map((s) => (
              <NavRow
                key={s.key}
                node={{ href: s.href, label: s.label, icon: `section-${s.key}`, ...(invalid.includes(s.key) && { alert: text.hasErrors }) }}
                current={s.key === current}
              />
            ))}
          </div>
        ))}
      </nav>
      <div data-shell="panel-foot" className="shrink-0 border-t border-sidebar-border py-2">
        <DrawerLink
          href={help.href}
          title={help.label}
          className="relative mx-2 flex h-7 items-center gap-2.5 rounded-md px-[5px] text-[14px] hover:bg-white/60 pointer-coarse:h-11 pointer-coarse:text-[15px] dark:hover:bg-white/5 group-data-[rail]/panel:wide:max-full:justify-center"
        >
          <CircleHelp className="size-3.5 shrink-0 text-muted-foreground pointer-coarse:size-4" strokeWidth={1.75} aria-hidden />
          <span className="flex-1 truncate group-data-[rail]/panel:wide:max-full:sr-only">{help.label}</span>
        </DrawerLink>
      </div>
    </>
  );
}
