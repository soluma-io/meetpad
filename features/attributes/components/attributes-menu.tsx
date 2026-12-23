"use client";

import { Download, Upload } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useSyncExternalStore, useTransition } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useServerText } from "@/lib/i18n/server-text-client";
import { exportAttributesCsvAction } from "../server/actions";

/** Hands the browser a file to save. */
function saveFile(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// The ⋮ closes (and unmounts its items) when Export is picked, so its error lives outside the menu.
let exportError: string | null = null;
const listeners = new Set<() => void>();
const showExportError = (message: string | null) => {
  exportError = message;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The last Export CSV error, under the section's heading (the ⋮ closes when Export is picked). */
export function AttributesExportError() {
  const error = useSyncExternalStore(subscribe, () => exportError, () => null);
  useEffect(() => () => showExportError(null), []);
  return error ? (
    <p role="alert" className="text-sm break-words text-destructive">
      {error}
    </p>
  ) : null;
}

/**
 * Import CSV (opens its sheet) and Export CSV (every member's values as a file, in the shape the
 * import reads): the items of the Member attributes section's ⋮.
 */
export function AttributesCsvItems({ teamId, importHref }: { teamId: string; importHref: string }) {
  const t = useTranslations("attributes.menu");
  const st = useServerText();
  const [exporting, startExport] = useTransition();
  return (
    <>
      <DropdownMenuItem asChild>
        <Link href={importHref} scroll={false}>
          <Upload aria-hidden />
          {t("import")}
        </Link>
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={exporting}
        onSelect={() =>
          startExport(async () => {
            try {
              const result = await exportAttributesCsvAction(teamId);
              if (result.status === "success" && result.filename && result.csv !== undefined) {
                saveFile(result.filename, result.csv);
                showExportError(null);
              } else showExportError(st(result.message) ?? t("exportFailed"));
            } catch {
              showExportError(t("exportFailed"));
            }
          })
        }
      >
        <Download aria-hidden />
        {t("export")}
      </DropdownMenuItem>
    </>
  );
}
