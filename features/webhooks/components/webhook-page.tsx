"use client";

import { Send, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useActionState, useState, useTransition } from "react";
import {
  CONFIG_FIELD_CLASS,
  ConfigField,
  DANGER_BUTTON_CLASS,
  DangerZone,
  ReadOnlySetting,
  SwitchList,
} from "@/components/config-fields";
import { ConfigSection } from "@/components/config-page";
import { SaveFooter } from "@/components/shell/save-footer";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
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
import { Combobox } from "@/components/ui/combobox";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { useServerText } from "@/lib/i18n/server-text-client";
import { ShownOnceSecret } from "@/features/apps/components/shown-once-secret";
import { isSavedEndpoint } from "../endpoint";
import type { SubscribableTrigger } from "../payload";
import {
  deleteWebhookAction,
  pingWebhookAction,
  rollSecretAction,
  saveWebhookAction,
  type WebhookActionState,
} from "../server/actions";
import type { WebhookScopeChoices } from "../server/service";
import {
  ALL,
  DEFAULT_TRIGGERS,
  type FilterRow,
  GROUPS,
  rowsFromTriggers,
  TRIGGER_GROUPS,
  type TriggerGroup,
  triggersFromRows,
} from "./filter-rows";
import { type TriggerT, triggerNames } from "./trigger-text";
import {
  SCOPE_KINDS,
  scopeId,
  scopeToken,
  targetFromFields,
  type WebhookScopeInfo,
  type WebhookScopeKind,
} from "./webhook-scope";

const LIST_HREF = "/settings/integrations";
const URL_EXAMPLE = "https://example.com/hooks/meetpad";
const idle: WebhookActionState = { status: "idle" };
const shortUrl = (url: string) => url.replace(/^https?:\/\//, "");

export type WebhookPageHook = {
  id: string;
  url: string;
  triggers: readonly string[];
  active: boolean;
  scope: WebhookScopeInfo;
};

/** A message under the fields, in the page's language; errors in the danger colour. */
function Note({ state, success }: { state: WebhookActionState; success?: string }) {
  const serverText = useServerText();
  if (state.status === "error" && state.message) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {serverText(state.message)}
      </p>
    );
  }
  if (state.status === "success" && success) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {success}
      </p>
    );
  }
  return null;
}

/** The Filters section: one row per subject and event, a remove button on each, and a last empty row that adds one. */
function FilterRows({
  rows,
  onChange,
  error,
}: {
  rows: FilterRow[];
  onChange: (rows: FilterRow[]) => void;
  error?: string;
}) {
  const t = useTranslations("integrations.webhook");
  const automation = useTranslations("automation.webhooks");
  const short = triggerNames(automation as TriggerT, "triggerShort");
  const set = (i: number, row: FilterRow) => onChange(rows.map((r, j) => (j === i ? row : r)));
  const groupSelect = (value: TriggerGroup | "", onPick: (g: TriggerGroup) => void, label: string) => (
    <Select value={value} onValueChange={(v) => onPick(v as TriggerGroup)}>
      <SelectTrigger
        aria-label={label}
        className={cn(CONFIG_FIELD_CLASS, "data-[size=default]:h-8 max-medium:data-[size=default]:h-10")}
      >
        <SelectValue placeholder={t("selectGroup")} />
      </SelectTrigger>
      <SelectContent>
        {GROUPS.map((g) => (
          <SelectItem key={g} value={g}>
            {t(`groups.${g}`)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  const ROW = "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_32px] items-center gap-2";
  return (
    <div className="flex flex-col gap-2" aria-describedby={error ? "filters-error" : undefined}>
      {rows.map((row, i) => {
        const events = TRIGGER_GROUPS[row.group] as readonly SubscribableTrigger[];
        const number = i + 1;
        return (
          <div key={i} className={ROW} data-testid="filter-row">
            {groupSelect(row.group, (group) => set(i, { group, event: ALL }), t("groupLabel", { number }))}
            <Select
              value={row.event}
              onValueChange={(event) => set(i, { group: row.group, event: event as FilterRow["event"] })}
            >
              <SelectTrigger
                aria-label={t("eventLabel", { number })}
                className={cn(CONFIG_FIELD_CLASS, "data-[size=default]:h-8 max-medium:data-[size=default]:h-10")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {events.length > 1 && <SelectItem value={ALL}>{t("allEvents")}</SelectItem>}
                {events.map((e) => (
                  <SelectItem key={e} value={e}>
                    {short[e]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="ghost"
              size="icon-bar"
              aria-label={t("removeFilter", { number })}
              onClick={() => onChange(rows.filter((_, j) => j !== i))}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        );
      })}
      <div className={ROW}>
        {groupSelect(
          "",
          (group) =>
            onChange([...rows, { group, event: TRIGGER_GROUPS[group].length > 1 ? ALL : TRIGGER_GROUPS[group][0] }]),
          t("groupLabel", { number: rows.length + 1 }),
        )}
        <Select disabled value="">
          <SelectTrigger
            aria-label={t("eventLabel", { number: rows.length + 1 })}
            className={cn(CONFIG_FIELD_CLASS, "data-[size=default]:h-8 max-medium:data-[size=default]:h-10")}
          >
            <SelectValue placeholder={t("allEvents")} />
          </SelectTrigger>
          <SelectContent />
        </Select>
        <span />
      </div>
      {error && (
        <FieldError id="filters-error" className="text-xs">
          {error}
        </FieldError>
      )}
    </div>
  );
}

/** The Scope field: what the webhook covers, then which team, person or event type. A new webhook has nothing picked. */
function ScopeFields({
  choices,
  kind,
  target,
  onKind,
  onTarget,
  error,
}: {
  choices: WebhookScopeChoices;
  kind: WebhookScopeKind | "";
  target: string;
  onKind: (kind: WebhookScopeKind) => void;
  onTarget: (target: string) => void;
  error?: string;
}) {
  const t = useTranslations("integrations.webhook");
  /** A kind with targets shows the error under its target (missing, or gone); otherwise under the kind. */
  const onTargetField = kind !== "" && kind !== "organization";
  const options =
    kind === "team"
      ? choices.teams.map((x) => ({ value: x.id, label: x.name }))
      : kind === "person"
        ? choices.people.map((x) => ({ value: x.id, label: `${x.name} <${x.email}>` }))
        : kind === "eventType"
          ? choices.eventTypes.map((x) => ({
              value: x.id,
              label: x.teamName
                ? t("eventTypeTeamOption", { title: x.title, team: x.teamName })
                : t("eventTypeOption", { title: x.title, owner: x.ownerName }),
            }))
          : [];
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-3">
      <ConfigField name="scope-kind" label={t("scopeLabel")} error={onTargetField ? undefined : error}>
        <Select value={kind} onValueChange={(v) => onKind(v as WebhookScopeKind)}>
          <SelectTrigger
            id="scope-kind"
            aria-invalid={error && !onTargetField ? true : undefined}
            className={cn(CONFIG_FIELD_CLASS, "data-[size=default]:h-8 max-medium:data-[size=default]:h-10")}
          >
            <SelectValue placeholder={t("scopePlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {SCOPE_KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                {t(`scopeKinds.${k}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ConfigField>
      {kind && kind !== "organization" && (
        <ConfigField name="scope-target" label={t(`targetLabel.${kind}`)} error={error}>
          <Combobox
            key={kind}
            id="scope-target"
            options={options}
            value={target}
            onValueChange={onTarget}
            placeholder={t(`targetPlaceholder.${kind}`)}
            searchPlaceholder={t("searchPlaceholder")}
            emptyText={t("noMatch")}
            className={CONFIG_FIELD_CLASS}
            aria-invalid={error ? true : undefined}
          />
        </ConfigField>
      )}
    </div>
  );
}

/** Rolls the signing secret (after a confirm) and shows the new one once. */
function RollSecret({ id }: { id: string }) {
  const t = useTranslations("integrations.webhook");
  const [state, roll, rolling] = useActionState<WebhookActionState>(rollSecretAction.bind(null, id), idle);
  const [, start] = useTransition();
  if (state.status === "success" && state.secret) {
    return <ShownOnceSecret id="webhook-secret" label={t("secretLabel")} secret={state.secret} hint={t("rolled")} />;
  }
  return (
    <div className="flex flex-col gap-3">
      <ReadOnlySetting
        id="webhook-secret"
        label={t("secretLabel")}
        value="whsec_••••••••••••••••"
        hint={t("secretHidden")}
      />
      <div>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="outline" className="h-8 font-normal max-medium:h-10" disabled={rolling}>
              {rolling && <Spinner />}
              {t("roll")}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("rollTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("rollBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="h-8 rounded-md">{t("confirmCancel")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" className="h-8 rounded-md" onClick={() => start(() => roll())}>
                {t("roll")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      <Note state={state} />
    </div>
  );
}

/** Send test: queues a test event to the address; its result shows in the log after a reload. */
function SendTest({ id }: { id: string }) {
  const t = useTranslations("integrations.webhook");
  const [state, ping, pinging] = useActionState<WebhookActionState>(pingWebhookAction.bind(null, id), idle);
  const [, start] = useTransition();
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        variant="outline"
        className="h-8 font-normal max-medium:h-10"
        disabled={pinging}
        onClick={() => start(() => ping())}
      >
        {pinging ? <Spinner /> : <Send aria-hidden />}
        {t("sendTest")}
      </Button>
      <Note state={state} success={t("testQueued")} />
    </div>
  );
}

/** Delete, last and red, behind a confirm; then back to the list. A refusal keeps the page and says why. */
function DeleteWebhook({ id, url }: { id: string; url: string }) {
  const t = useTranslations("integrations.webhook");
  const serverText = useServerText();
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <DangerZone description={t("deleteDescription")}>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className={cn(DANGER_BUTTON_CLASS, "font-normal max-medium:h-11 max-medium:w-full")}
            disabled={pending}
          >
            {pending ? <Spinner /> : <Trash2 aria-hidden />}
            {t("delete")}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription className="break-all">{t("deleteBody", { url })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-8 rounded-md">{t("confirmCancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="h-8 rounded-md"
              onClick={() =>
                start(async () => {
                  setError(undefined);
                  try {
                    const result = await deleteWebhookAction(id);
                    if (result.status === "success") router.replace(LIST_HREF);
                    else setError(serverText(result.message) ?? t("deleteFailed"));
                  } catch {
                    setError(t("deleteFailed"));
                  }
                })
              }
            >
              {t("delete")}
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
 * A webhook's own page, or a new one: Settings / Integrations / <address or New>, Cancel and Save
 * in the footer.
 * Sections: Endpoint URL, Scope (nothing is preselected for a new webhook, so Save waits for
 * one), Filters as rows, Active (on), Signing secret, then for a saved webhook its deliveries and
 * the Danger zone. A new webhook's signing secret is shown once, after Save.
 */
export function WebhookPage({
  hook,
  choices,
  allowPrivate,
  deliveries,
}: {
  hook: WebhookPageHook | null;
  /** What the Scope field offers. */
  choices: WebhookScopeChoices;
  allowPrivate: boolean;
  /** The saved webhook's delivery log, drawn by the server. */
  deliveries?: ReactNode;
}) {
  const w = useTranslations("integrations.webhook");
  const serverText = useServerText();
  const [state, submit, saving] = useActionState<WebhookActionState, FormData>(
    saveWebhookAction.bind(null, hook?.id ?? null),
    idle,
  );
  const [url, setUrl] = useState(hook?.url ?? "");
  const [kind, setKind] = useState<WebhookScopeKind | "">(hook?.scope.kind ?? "");
  const [target, setTarget] = useState(hook ? (scopeId(hook.scope) ?? "") : "");
  const [rows, setRows] = useState<FilterRow[]>(() => rowsFromTriggers(hook ? hook.triggers : DEFAULT_TRIGGERS));
  const [active, setActive] = useState(hook ? hook.active : true);
  /** The scope last sent: its error (none picked, or no longer there) shows until another is picked. */
  const [sentToken, setSentToken] = useState<string | null>(null);

  const triggers = triggersFromRows(rows);
  const scope = targetFromFields(kind, target);
  const token = scope ? scopeToken(scope) : "";
  // Changed from what the page opened with (a new webhook: from its empty fields), which leaving drops.
  const changed = hook
    ? !isSavedEndpoint(url, hook.url) ||
      token !== scopeToken(targetFromFields(hook.scope.kind, scopeId(hook.scope))!) ||
      triggers.join() !== triggersFromRows(rowsFromTriggers(hook.triggers)).join() ||
      active !== hook.active
    : url.trim() !== "" || kind !== "" || triggers.join() !== triggersFromRows(rowsFromTriggers(DEFAULT_TRIGGERS)).join() || !active;
  // A new webhook can be saved as soon as it is valid.
  const dirty = !hook || changed;
  const valid = triggers.length > 0 && url.trim() !== "" && scope !== null;
  const created = !hook && state.status === "success" && state.id ? { id: state.id, secret: state.secret } : null;
  const errors = state.fieldErrors ?? {};

  const crumb = hook ? shortUrl(hook.url) : w("newTitle");
  const footer = created ? (
    <div data-shell="save-footer" className="sticky bottom-0 -mx-4 flex min-h-12 items-center justify-end border-t border-border bg-background px-4 py-2 medium:-mx-8 medium:px-8">
      <Button size="primary" asChild>
        <Link href={`/settings/integrations/webhooks/${created.id}`}>{w("done")}</Link>
      </Button>
    </div>
  ) : (
    <SaveFooter form="webhook-form" label={w("save")} dirty={changed} disabled={!valid || !dirty} saving={saving} cancel={{ href: LIST_HREF, label: w("cancel") }} />
  );

  return (
    <SettingsFrame
      crumbs={[{ label: crumb }]}
      sectionHref="/settings/integrations?tab=webhooks"
      footer={footer}
    >
      {created ? (
        <ConfigSection id="secret-heading" title={w("secretTitle")} description={w("created")}>
          {created.secret && <ShownOnceSecret id="webhook-secret" label={w("secretLabel")} secret={created.secret} />}
        </ConfigSection>
      ) : (
        <form
          id="webhook-form"
          action={submit}
          noValidate
          onSubmit={(e) => {
            if (saving || !valid || !dirty) e.preventDefault();
            else setSentToken(token);
          }}
          className="flex min-w-0 flex-col gap-8"
        >
          {triggers.map((tr) => (
            <input key={tr} type="hidden" name="triggers" value={tr} />
          ))}
          <input type="hidden" name="active" value={active ? "true" : "false"} />
          <input type="hidden" name="scope" value={token} />
          <ConfigSection id="endpoint-heading" title={w("endpointTitle")} description={w("endpointDescription")}>
            <ConfigField
              name="webhook-url"
              label={w("endpointLabel")}
              hint={allowPrivate ? w("hintPrivate") : w("hintPublic")}
              error={serverText(errors.url)}
            >
              <Input
                id="webhook-url"
                name="url"
                type="url"
                inputMode="url"
                placeholder={URL_EXAMPLE}
                maxLength={2048}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                aria-invalid={errors.url ? true : undefined}
                aria-describedby={errors.url ? "webhook-url-error" : "webhook-url-hint"}
                className={CONFIG_FIELD_CLASS}
              />
            </ConfigField>
          </ConfigSection>
          <ConfigSection id="scope-heading" title={w("scopeTitle")} description={w("scopeDescription")}>
            <ScopeFields
              choices={choices}
              kind={kind}
              target={target}
              onKind={(next) => {
                setKind(next);
                setTarget("");
              }}
              onTarget={setTarget}
              error={sentToken === token ? serverText(errors.scope) : undefined}
            />
          </ConfigSection>
          <ConfigSection id="filters-heading" title={w("filtersTitle")} description={w("filtersDescription")}>
            <FilterRows
              rows={rows}
              onChange={setRows}
              error={triggers.length === 0 ? w("needOne") : serverText(errors.triggers)}
            />
          </ConfigSection>
          <ConfigSection id="active-heading" title={w("activeTitle")}>
            <SwitchList>
              <div className="flex min-h-14 items-center gap-3 px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <label htmlFor="webhook-active" className="text-sm font-medium">
                    {w("activeRow")}
                  </label>
                  <span id="webhook-active-hint" className="text-xs text-muted-foreground">
                    {w("activeDescription")}
                  </span>
                </div>
                <Switch
                  id="webhook-active"
                  checked={active}
                  onCheckedChange={setActive}
                  aria-describedby="webhook-active-hint"
                />
              </div>
            </SwitchList>
          </ConfigSection>
          {/* A scope that is gone is said once, under the Scope field. */}
          <Note
            state={state.message && state.message === errors.scope ? idle : state}
            success={hook ? w("saved") : undefined}
          />
        </form>
      )}
      {!created && (
        <ConfigSection id="secret-heading" title={w("secretTitle")} description={w("secretDescription")}>
          {hook ? (
            <RollSecret id={hook.id} />
          ) : (
            <ReadOnlySetting id="webhook-secret" label={w("secretLabel")} value={w("secretPending")} hideLabel />
          )}
        </ConfigSection>
      )}
      {hook && (
        <>
          <ConfigSection id="deliveries-heading" title={w("deliveriesTitle")} description={w("deliveriesDescription")}>
            <SendTest id={hook.id} />
            {deliveries}
          </ConfigSection>
          <DeleteWebhook id={hook.id} url={hook.url} />
        </>
      )}
    </SettingsFrame>
  );
}
