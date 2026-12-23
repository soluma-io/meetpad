"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { DANGER_BUTTON_CLASS, DangerZone } from "@/components/config-fields";
import { type Crumb, PageHeader } from "@/components/page-header";
import { PageFrame } from "@/components/shell/page-frame";
import { SaveFooter } from "@/components/shell/save-footer";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";
import { useServerText } from "@/lib/i18n/server-text-client";
import { deleteAttributeAction } from "../server/actions";
import type { AttributeDef } from "./attribute-draft";
import { AttributeFields, useAttributeForm } from "./attribute-form";

const FORM_ID = "attribute-form";

/** Delete, last and red, behind a confirm; then back to the team's Member attributes. */
function DeleteAttribute({ teamId, attribute, listHref }: { teamId: string; attribute: AttributeDef; listHref: string }) {
  const t = useTranslations("attributes.page");
  const ts = useTranslations("attributes.sheet");
  const st = useServerText();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const remove = () =>
    start(async () => {
      const state = await deleteAttributeAction(teamId, attribute.id);
      setOpen(false);
      if (state.status === "success") return router.replace(listHref);
      setError(st(state.message) ?? ts("failed"));
    });
  return (
    <DangerZone description={t("deleteDescription")}>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogTrigger asChild>
          <Button type="button" variant="outline" className={cn(DANGER_BUTTON_CLASS, "font-normal max-medium:h-11 max-medium:w-full")} disabled={pending}>
            {pending ? <Spinner /> : <Trash2 aria-hidden />}
            {ts("delete")}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{ts("deleteTitle", { name: attribute.name })}</AlertDialogTitle>
            <AlertDialogDescription>{ts("deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-8 rounded-md">{ts("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="h-8 rounded-md"
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              {ts("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </DangerZone>
  );
}

/**
 * An attribute's own page (rule 14), opened from its row on the team's Settings tab: the path
 * ends in the team and the attribute's name, the title is the name. The column holds Name, Key,
 * Type and a select's Options, then the Danger zone with Delete; Cancel and Save are pinned at
 * its foot (Save also on Mod+Enter; saving returns to the tab). Saving is explicit, not on each
 * change: a half-typed option list or a type change is one edit, and the server may refuse a type
 * change once members have values.
 */
export function AttributePage({ teamId, attribute, crumbs, listHref }: { teamId: string; attribute: AttributeDef; crumbs: Crumb[]; listHref: string }) {
  const t = useTranslations("attributes.page");
  const router = useRouter();
  const form = useAttributeForm(teamId, attribute, () => router.replace(listHref));
  return (
    <PageFrame
      kind="form"
      header={<PageHeader crumbs={[...crumbs, { label: attribute.name }]} />}
      footer={
        <SaveFooter
          form={FORM_ID}
          label={t("save")}
          dirty={form.dirty}
          disabled={!form.dirty}
          saving={form.saving}
          cancel={{ href: listHref, label: t("cancel") }}
        />
      }
    >
      <AttributeFields form={form} formId={FORM_ID} />
      <DeleteAttribute teamId={teamId} attribute={attribute} listHref={listHref} />
    </PageFrame>
  );
}
