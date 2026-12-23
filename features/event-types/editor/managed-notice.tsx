"use client";

import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { Banner } from "@/components/banner";
import { locksSection } from "./managed";
import { editorPathAt, isSectionKey } from "./sections";
import { useEditorState } from "./state";

/**
 * Above a section of a managed copy whose settings are all the member's own: whose copy it is. A
 * section with locked settings says so itself, in its one reason (state.tsx, Section).
 */
export function ManagedNotice() {
  const { locks } = useEditorState().config;
  const t = useTranslations("eventTypes.editor");
  const section = editorPathAt(usePathname())?.section;
  if (!locks || locksSection(locks, isSectionKey(section) ? section : null)) return null;
  return (
    <Banner tone="info" title={t("managedTitle", { team: locks.team })}>
      {t("managedOwn")}
    </Banner>
  );
}
