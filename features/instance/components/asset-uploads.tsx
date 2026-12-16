"use client";

import { RotateCcw, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useActionState, useTransition } from "react";
import { ConfigSection } from "@/components/config-page";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { type ActionState, idle } from "@/lib/actions";
import { cn } from "@/lib/cn";
import { useServerText } from "@/lib/i18n/server-text-client";
import { ASSET_RULES } from "../assets";
import type { AssetKind } from "../defaults";
import { resetAssetAction, uploadAssetAction } from "../server/actions";

/** `alt` and `reset` are whole sentences, so each language words them its own way. */
type AssetSlot = { kind: AssetKind; label: string; hint: string; alt: string; reset: string; url: string | null; dark?: boolean };

const ACCEPT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg,.jpeg",
  "image/webp": ".webp",
  "image/x-icon": ".ico",
  "image/svg+xml": ".svg",
};

/**
 * One image (rule 13): a square preview, its name and helper line, Upload and Use default (icon
 * and word). Picking a file uploads it at once; Use default puts MeetPad's back. An error shows
 * under the row. No <form> of its own: the row sits inside the Identity tab's saving form.
 */
function AssetRow({ slot }: { slot: AssetSlot }) {
  const t = useTranslations("admin.assets");
  const serverText = useServerText();
  const [uploadState, upload, uploading] = useActionState<ActionState, FormData>(uploadAssetAction, idle);
  const [resetState, reset, resetting] = useActionState<ActionState, FormData>(resetAssetAction, idle);
  const [, startTransition] = useTransition();
  const rule = ASSET_RULES[slot.kind];
  const message = serverText(uploadState.status === "error" ? uploadState.message : resetState.status === "error" ? resetState.message : undefined);
  const inputId = `asset-${slot.kind}`;
  const labelId = `asset-${slot.kind}-label`;
  const send = (dispatch: (data: FormData) => void, file?: File) => {
    const data = new FormData();
    data.set("kind", slot.kind);
    if (file) data.set("file", file);
    startTransition(() => dispatch(data));
  };
  return (
    <div data-invalid={message ? true : undefined} className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center gap-3">
        <div
          className={cn(
            "flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border",
            // The dark logo on the dark page background (the instance's own), whatever the current mode.
            slot.dark ? "dark bg-background" : "bg-muted/40",
          )}
        >
          {slot.url ? (
            // eslint-disable-next-line @next/next/no-img-element -- preview of our own branding route
            <img src={slot.url} alt={slot.alt} className="max-h-14 max-w-14 object-contain" />
          ) : (
            <span className="text-xs text-muted-foreground">{t("default")}</span>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <span id={labelId} className="text-sm font-medium">{slot.label}</span>
          <div className="flex flex-wrap gap-2">
            <input
              id={inputId}
              type="file"
              aria-labelledby={labelId}
              accept={rule.types.map((t) => ACCEPT[t]).join(",")}
              className="sr-only"
              tabIndex={-1}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                if (file) send(upload, file);
                e.currentTarget.value = "";
              }}
            />
            <Button type="button" variant="outline" className="h-7 font-normal" disabled={uploading} onClick={() => document.getElementById(inputId)?.click()}>
              {uploading ? <Spinner /> : <Upload aria-hidden />}
              {t("upload")}
            </Button>
            {slot.url && (
              <Button
                type="button"
                variant="outline"
                className="h-7 font-normal"
                disabled={resetting}
                aria-label={slot.reset}
                onClick={() => send(reset)}
              >
                {resetting ? <Spinner /> : <RotateCcw aria-hidden />}
                {t("useDefault")}
              </Button>
            )}
          </div>
          <span title={slot.hint} className="text-xs text-muted-foreground">
            {t("rule", { types: rule.types.map((type) => ACCEPT[type].split(",")[0].slice(1).toUpperCase()).join(", "), kb: rule.maxBytes / 1024 })}
          </span>
        </div>
      </div>
      {message && <FieldError className="text-xs">{message}</FieldError>}
    </div>
  );
}

/** The logo and icons: one section, a row each; they save as soon as a file is picked. Stored in the database. */
export function AssetUploads({ slots }: { slots: AssetSlot[] }) {
  const t = useTranslations("admin.assets");
  return (
    <ConfigSection
      id="images-heading"
      title={t("title")}
      description={t("description")}
    >
      <div className="grid gap-4 medium:grid-cols-2">
        {slots.map((slot) => (
          <AssetRow key={slot.kind} slot={slot} />
        ))}
      </div>
    </ConfigSection>
  );
}
