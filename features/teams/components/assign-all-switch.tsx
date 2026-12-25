"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

/**
 * "Assign all team members" (TEAM-020): one switch for every team event type that has members, the Hosts of a
 * collective or round-robin type and the Assignment of a managed one. `hint` says what it means there; `children`
 * (drawn under it while it is on) narrows it, as a managed type's attribute filter does.
 */
export function AssignAllSwitch({
  checked,
  onCheckedChange,
  hint,
  children,
}: {
  checked: boolean;
  onCheckedChange: (on: boolean) => void;
  hint: string;
  children?: ReactNode;
}) {
  const t = useTranslations("teams.hosts");
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3">
      <div className="flex items-start gap-3">
        <Switch id="assign-all" checked={checked} onCheckedChange={onCheckedChange} aria-describedby="assign-all-hint" />
        <div className="flex flex-col gap-0.5">
          <Label htmlFor="assign-all">{t("assignAll")}</Label>
          <span id="assign-all-hint" className="text-[13px] text-muted-foreground">
            {hint}
          </span>
        </div>
      </div>
      {checked && children}
    </div>
  );
}
