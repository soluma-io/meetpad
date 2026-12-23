"use client";

import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ReadOnlyValue } from "@/components/config-fields";
import { Button } from "@/components/ui/button";

/**
 * A secret shown once (an app's secret, a webhook's signing secret): a read-only field the
 * column's width with Copy beside it, and a line saying it will not be shown again. The page
 * draws it only in the answer to the action that made the secret; a reload loses it for good.
 */
export function ShownOnceSecret({
  id,
  label,
  secret,
  hint,
}: {
  id: string;
  label: string;
  secret: string;
  hint?: string;
}) {
  const t = useTranslations("integrations.secret");
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="shown-once-secret">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <div className="flex min-w-0 items-start gap-2">
        <ReadOnlyValue
          id={id}
          value={secret}
          code
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
          aria-describedby={`${id}-hint`}
        />
        <Button type="button" variant="outline" className="h-8 shrink-0 font-normal max-medium:h-10" onClick={copy}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? t("copied") : t("copy")}
        </Button>
      </div>
      <p id={`${id}-hint`} className="text-xs text-attention">
        {hint ?? t("once")}
      </p>
    </div>
  );
}
