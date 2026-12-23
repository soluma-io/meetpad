"use client";

import { Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { ConfigField } from "@/components/config-fields";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { type ImportAttributesState, importAttributesCsvAction } from "../server/actions";

const FORM_ID = "attributes-import-form";

/**
 * Import CSV (rules 2 and 3), opened from the ⋮ of Member attributes: what the file holds (email, then
 * one column per attribute key, as Export CSV writes it), a file field, Import in the footer. The
 * result stays in the sheet: how many members changed, then each line that did not and why.
 */
export function ImportAttributesSheet({ teamId, keys, closeHref }: { teamId: string; keys: readonly string[]; closeHref: string }) {
  const t = useTranslations("attributes.import");
  const st = useServerText();
  const [state, action, pending] = useActionState<ImportAttributesState, FormData>(importAttributesCsvAction.bind(null, teamId), idle);
  const failed = state.failed ?? [];
  const header = ["email", ...keys].join(",");
  return (
    <ShellSheet icon={Upload} title={t("title")} closeHref={closeHref} footer={{ action: <SheetAction form={FORM_ID}>{t("submit")}</SheetAction> }}>
      <form id={FORM_ID} action={action} aria-busy={pending || undefined} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2 text-sm text-muted-foreground">
          <p>{t("intro")}</p>
          <p>{t("selectHint")}</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t("columns")}</span>
          <code className="block overflow-x-auto rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs whitespace-nowrap">{header}</code>
          <span className="text-xs text-muted-foreground">{t("exportTip")}</span>
        </div>
        <ConfigField name="attributes-import-file" label={t("file")} hint={t("fileHint")}>
          <Input
            id="attributes-import-file"
            name="file"
            type="file"
            accept=".csv,text/csv"
            required
            aria-describedby="attributes-import-file-hint"
            className="h-auto py-1.5"
          />
        </ConfigField>
        {state.status !== "idle" && (
          <div role="status" className="flex flex-col gap-2">
            {state.updated !== undefined && <p className="text-sm">{t("updated", { count: state.updated })}</p>}
            {state.updated === undefined && state.message && (
              <Alert variant="destructive">
                <AlertDescription>{st(state.message)}</AlertDescription>
              </Alert>
            )}
            {failed.length > 0 && (
              <section aria-labelledby="attributes-import-failed" className="flex flex-col gap-1">
                <h3 id="attributes-import-failed" className="text-sm font-semibold text-destructive">
                  {t("failedTitle", { count: failed.length })}
                </h3>
                <ul className="flex flex-col gap-0.5 text-sm text-muted-foreground">
                  {failed.map((f, i) => (
                    <li key={`${f.line}-${i}`}>{f.line > 0 ? t("line", { line: f.line, message: st(f.message) }) : st(f.message)}</li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </form>
    </ShellSheet>
  );
}
