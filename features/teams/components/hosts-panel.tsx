"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { FieldRow } from "@/components/section-layout";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { ActionState } from "@/lib/actions";
import { PRIORITY_LABELS } from "@/lib/availability/round-robin";
import type { HostForm } from "../schemas";
import { AssignAllSwitch } from "./assign-all-switch";
import { PayloadForm } from "./payload-form";

type Member = { userId: string; name: string };

/**
 * Hosts of a collective or round-robin event type (TEAM-004…007). Round robin shows the fixed
 * toggle, weight and priority; collective hosts always attend.
 */
export function HostsPanel({
  members,
  initial,
  initialAssignAll,
  windowDays,
  roundRobin,
  action,
  inEditor,
}: {
  members: Member[];
  initial: HostForm[];
  /** "Assign all team members" is on: everyone hosts, including people who join later. */
  initialAssignAll: boolean;
  windowDays: number;
  roundRobin: boolean;
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  /** A section of the event type editor: its Save, at the foot, sends this too. */
  inEditor?: boolean;
}) {
  const t = useTranslations("teams.hosts");
  const tp = useTranslations("teams.priorities");
  const [picked, setHosts] = useState<HostForm[]>(initial);
  const [assignAll, setAssignAll] = useState(initialAssignAll);
  const [rrWindow, setRrWindow] = useState(windowDays);
  const pickedById = new Map(picked.map((h) => [h.userId, h]));
  // With assign-all every member hosts; settings already chosen for someone are kept.
  const hosts = assignAll
    ? members.map((m) => pickedById.get(m.userId) ?? { userId: m.userId, isFixed: !roundRobin, weight: 100, priority: 2 })
    : picked;
  const byId = new Map(hosts.map((h) => [h.userId, h]));
  const toggle = (userId: string, on: boolean) =>
    setHosts((list) =>
      on
        ? [...list, { userId, isFixed: !roundRobin, weight: 100, priority: 2 }]
        : list.filter((h) => h.userId !== userId),
    );
  const patch = (userId: string, change: Partial<HostForm>) =>
    setHosts(() => hosts.map((h) => (h.userId === userId ? { ...h, ...change } : h)));
  const switchAssignAll = (on: boolean) => {
    // Turning it off keeps today's members as hosts, so nothing changes until boxes are unticked.
    setHosts(hosts);
    setAssignAll(on);
  };

  return (
    <section className="flex flex-col gap-3">
      {/* The heading and its intro as every editor section has them (Section in the editor's state). */}
      <div className="flex flex-col gap-1">
        <h2 className={inEditor ? "text-base font-semibold" : "font-medium"}>{t("title")}</h2>
        <p className="text-sm text-muted-foreground">{roundRobin ? t("introRoundRobin") : t("introCollective")}</p>
      </div>
      {hosts.length === 0 && (
        <Alert variant="destructive">
          <AlertDescription>{t("none")}</AlertDescription>
        </Alert>
      )}
      <PayloadForm action={action} payload={{ hosts, roundRobinWindowDays: rrWindow, assignAll }} submitLabel={t("save")} editorExtra={inEditor}>
        {(errors) => (
          <>
            <AssignAllSwitch
              checked={assignAll}
              onCheckedChange={switchAssignAll}
              hint={roundRobin ? t("assignAllHintRoundRobin") : t("assignAllHintCollective")}
            />
            <ul data-pick-list className="flex flex-col gap-2">
              {members.map((m) => {
                const host = byId.get(m.userId);
                return (
                  <li
                    key={m.userId}
                    className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-2 text-sm"
                  >
                    <Field orientation="horizontal" className="w-auto min-w-40 flex-1">
                      <Checkbox
                        id={`host-${m.userId}`}
                        checked={Boolean(host)}
                        disabled={assignAll}
                        onCheckedChange={(v) => toggle(m.userId, v === true)}
                      />
                      <FieldLabel htmlFor={`host-${m.userId}`} className="font-normal">
                        {m.name}
                      </FieldLabel>
                    </Field>
                    {host && roundRobin && (
                      <>
                        <Field orientation="horizontal" className="w-auto">
                          <Switch
                            id={`host-fixed-${m.userId}`}
                            checked={host.isFixed}
                            onCheckedChange={(isFixed) => patch(m.userId, { isFixed })}
                          />
                          <FieldLabel htmlFor={`host-fixed-${m.userId}`} className="font-normal">
                            {t("fixed")}
                          </FieldLabel>
                        </Field>
                        <Label className="font-normal">
                          {t("weight")}
                          <Input
                            type="number"
                            min={1}
                            max={1000}
                            className="w-20"
                            value={host.weight}
                            aria-label={t("weightFor", { name: m.name })}
                            onChange={(e) => patch(m.userId, { weight: Number(e.target.value) || 1 })}
                          />
                        </Label>
                        <div className="flex items-center gap-2">
                          <span>{t("priority")}</span>
                          <Select
                            value={String(host.priority)}
                            onValueChange={(v) => patch(m.userId, { priority: Number(v) })}
                          >
                            <SelectTrigger className="w-28" aria-label={t("priorityFor", { name: m.name })}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {PRIORITY_LABELS.map((priority, value) => (
                                <SelectItem key={priority} value={String(value)}>
                                  {tp(priority)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            {errors.hosts && <p className="text-xs text-destructive">{errors.hosts}</p>}
            {roundRobin && (
              // A setting of the section, so a row like the editor's others (label left, the number beside it).
              <FieldRow label={t("window")} htmlFor="rr-window" error={errors.roundRobinWindowDays}>
                <Input
                  id="rr-window"
                  type="number"
                  min={1}
                  max={365}
                  className="w-40"
                  value={rrWindow}
                  onChange={(e) => setRrWindow(Number(e.target.value) || 1)}
                />
              </FieldRow>
            )}
          </>
        )}
      </PayloadForm>
    </section>
  );
}
