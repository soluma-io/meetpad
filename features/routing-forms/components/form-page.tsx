import { Inbox, type LucideIcon, Share2, Split, TextCursorInput } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { type Crumb, PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/shell/empty-state";
import { PageFrame } from "@/components/shell/page-frame";
import { SaveFooter } from "@/components/shell/save-footer";
import { ViewRow, ViewTabs } from "@/components/shell/view-row";
import { Button } from "@/components/ui/button";
import type { DbOrTx } from "@/db/client";
import { CopyButton } from "@/features/dashboard/components/copy-button";
import { EmbedSheet } from "@/features/embed/components/embed-sheet";
import { dateTimeIn } from "@/features/apps/components/viewer-time";
import { formTarget } from "@/features/embed/targets";
import { requestTime } from "@/lib/clock";
import type { FormatPrefs } from "@/lib/format";
import { routedTo } from "../overview";
import { formHref, type FormTab } from "../paths";
import { DEFAULT_ROUTING_FORM } from "../schemas";
import { createRoutingFormAction, saveRoutingFormAction } from "../server/actions";
import type { CsvResponse } from "../server/csv";
import { responseTitles } from "../server/overview";
import { listEventTypeOptions, type RoutingFormRow } from "../server/service";
import { FormActionsMenu } from "./delete-form-button";
import { ROUTING_FORM_ID, RoutingFormBuilder } from "./routing-form-builder";
import { organizationAppUrl } from "@/lib/tenant/origin";

/**
 * Where a form stands under its place (Routing forms for a person's, Teams for a team's): the levels
 * the top bar puts before the form's name (none, or the team), and the list the form belongs to.
 */
export type FormPlace = { crumbs: Crumb[]; listHref: string };

const TABS = ["questions", "rules", "responses", "share"] as const;
type Tab = (typeof TABS)[number];
/** One glyph per view, at 16 px beside its word. */
const TAB_ICONS: Record<Tab, LucideIcon> = { questions: TextCursorInput, rules: Split, responses: Inbox, share: Share2 };
const tabIcon = (tab: Tab) => {
  const Icon = TAB_ICONS[tab];
  return <Icon strokeWidth={1.75} />;
};
const DAY_MS = 86_400_000;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const answerText = (value: string | string[] | number | undefined): string =>
  Array.isArray(value) ? value.join(", ") : value === undefined ? "" : String(value);

/** A row of the Share tab: what it is, its value, the action. */
const SHARE_ROW = "grid items-center gap-x-3 gap-y-1 border-b border-border py-2 medium:grid-cols-[180px_minmax(0,1fr)_120px_28px]";
const RESPONSE_COLS = "medium:grid-cols-[140px_minmax(0,1fr)_160px_160px]";
const RESPONSE_ROW = `grid gap-x-3 gap-y-1 border-b border-border px-2 py-2 ${RESPONSE_COLS}`;

/**
 * A routing form's page, a person's own or a team's, for whoever may manage it: Questions, Rules,
 * Responses and Share, each its own `?tab=`. The caller has checked access and names the place;
 * the form's name ends the top bar's path.
 */
export async function RoutingFormView({
  db,
  form,
  rows,
  place,
  owner,
  prefs,
  query,
}: {
  db: DbOrTx;
  form: RoutingFormRow;
  rows: readonly CsvResponse[];
  place: FormPlace;
  /** Who owns the form, for the view row's end: "you" or the team's name. */
  owner: string;
  /** The reader's language, zone and clock, for the responses' times. */
  prefs: FormatPrefs;
  query: Readonly<Record<string, string | string[] | undefined>>;
}) {
  const [t, tr, tf] = await Promise.all([
    getTranslations("routingForms.form"),
    getTranslations("routingForms.responses"),
    getTranslations("routingForms.share"),
  ]);
  const [titles, say] = await Promise.all([responseTitles(db, rows), getTranslations("routingForms.text")]);
  const tab: Tab = TABS.find((t) => t === first(query.tab)) ?? "questions";
  const eventTypes = await listEventTypeOptions(db, { userId: form.ownerUserId, teamId: form.teamId });
  const now = requestTime();
  const recent = rows.filter((r) => now - r.createdAt.getTime() < 30 * DAY_MS).length;
  const appUrl = await organizationAppUrl();
  const publicUrl = `${appUrl}/forms/${form.id}`;
  const headlessUrl = `${publicUrl}/route?${form.fields[0]?.key ?? "field"}=value`;
  const href = (to?: FormTab) => formHref(form, to);
  const embed = formTarget({ id: form.id, name: form.name });
  const sheet = first(query.embed) === `form:${form.id}` && embed ? <EmbedSheet target={embed} closeHref={href("share")} /> : null;
  const ruleNumber = (ruleId: string) => form.rules.findIndex((r) => r.id === ruleId) + 1;
  const editing = tab === "questions" || tab === "rules";
  const when = dateTimeIn(prefs);

  return (
    <PageFrame
      // Responses are a list; the questions, the rules and sharing are the form's configuration.
      kind={tab === "responses" ? "list" : "form"}
      sheet={sheet}
      header={
        <PageHeader
          crumbs={[...place.crumbs, { label: form.name }]}
          status={form.disabled ? t("notAccepting") : t("accepting")}
          actions={<FormActionsMenu formId={form.id} name={form.name} accepting={!form.disabled} />}
        />
      }
      tabs={
        <ViewRow
          end={
            // A phone keeps the row for the four tabs; the note waits for a wider screen.
            <span className="text-xs text-muted-foreground max-medium:hidden">
              {tab === "responses" ? t("endResponses", { recent, owner }) : t("end", { owner })}
            </span>
          }
        >
          <ViewTabs
            label={t("tabsLabel")}
            tabs={[
              { label: t("tabQuestions"), count: form.fields.length, href: href(), current: tab === "questions", icon: tabIcon("questions") },
              { label: t("tabRules"), count: form.rules.length, href: href("rules"), current: tab === "rules", icon: tabIcon("rules") },
              { label: t("tabResponses"), count: rows.length, href: href("responses"), current: tab === "responses", icon: tabIcon("responses") },
              { label: t("tabShare"), href: href("share"), current: tab === "share", icon: tabIcon("share") },
            ]}
          />
        </ViewRow>
      }
      footer={editing && <SaveFooter form={ROUTING_FORM_ID} label={t("save")} dirty={null} cancel={{ href: place.listHref, label: t("cancel") }} />}
    >
      {editing && (
        <RoutingFormBuilder
          view={tab}
          initial={{
            name: form.name,
            description: form.description,
            fields: form.fields,
            rules: form.rules,
            fallback: form.fallback,
            disabled: form.disabled,
          }}
          eventTypes={eventTypes}
          action={saveRoutingFormAction.bind(null, form.id)}
        />
      )}

      {tab === "responses" &&
        (rows.length === 0 ? (
          <EmptyState icon={Inbox} title={tr("emptyTitle")}>{tr("empty")}</EmptyState>
        ) : (
          <section aria-label={tr("label", { name: form.name })}>
            <div aria-hidden className={`hidden h-8 items-center gap-x-3 border-b border-border px-2 text-xs font-medium text-muted-foreground medium:grid ${RESPONSE_COLS}`}>
              <span>{tr("colTime")}</span>
              <span>{tr("colAnswers")}</span>
              <span>{tr("colMatched")}</span>
              <span>{tr("colRouted")}</span>
            </div>
            <ul>
              {rows.map((r) => {
                const n = r.matchedRuleId === null ? 0 : ruleNumber(r.matchedRuleId);
                return (
                  <li key={r.id} className={RESPONSE_ROW}>
                    <time dateTime={r.createdAt.toISOString()} className="text-xs text-muted-foreground tabular-nums">
                      {when(r.createdAt)}
                    </time>
                    <span className="min-w-0 text-sm break-words">
                      {form.fields
                        .map((f) => [f.label || f.key, answerText(r.answers[f.key])] as const)
                        .filter(([, value]) => value !== "")
                        .map(([label, value]) => `${label}: ${value}`)
                        .join(" · ")}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {r.matchedRuleId === null ? tr("fallback") : n > 0 ? tr("rule", { n }) : tr("deletedRule")}
                    </span>
                    <span className="min-w-0 text-sm break-all">{routedTo(r.action, titles, say)}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}

      {tab === "share" && (
        <section aria-label={tf("label")}>
          <div className={SHARE_ROW}>
            <span className="text-sm font-medium">{tf("publicLink")}</span>
            <a href={publicUrl} className="min-w-0 font-mono text-xs break-all underline-offset-4 hover:underline">
              {publicUrl}
            </a>
            <CopyButton value={publicUrl} variant="outline" size="bar" aria-label={tf("copyPublic")} className="justify-self-start" iconClassName="size-3.5">
              {tf("copy")}
            </CopyButton>
          </div>
          {embed && (
            <div className={SHARE_ROW}>
              <span className="text-sm font-medium">{tf("embed")}</span>
              <span className="text-xs text-muted-foreground">{tf("embedHint")}</span>
              <Button asChild variant="outline" size="bar" className="justify-self-start">
                <Link href={`${href("share")}&embed=form:${form.id}`} scroll={false}>
                  {tf("getCode")}
                </Link>
              </Button>
            </div>
          )}
          <div className={SHARE_ROW}>
            <span className="text-sm font-medium">{tf("headless")}</span>
            <code className="min-w-0 font-mono text-xs break-all">{headlessUrl}</code>
            <CopyButton value={headlessUrl} variant="outline" size="bar" aria-label={tf("copyHeadless")} className="justify-self-start" iconClassName="size-3.5">
              {tf("copy")}
            </CopyButton>
          </div>
          <p className="py-2 text-xs text-muted-foreground">{tf("headlessHint")}</p>
        </section>
      )}
    </PageFrame>
  );
}

/**
 * A new routing form, owned by the person (`teamId` null) or by a team. The caller has checked
 * access and names the place; "New form" ends the top bar's path. The owner is bound here, so a
 * new form never changes hands on the way.
 */
export async function NewRoutingFormView({ db, userId, teamId, place }: { db: DbOrTx; userId: string; teamId: string | null; place: FormPlace }) {
  const t = await getTranslations("routingForms.newPage");
  const eventTypes = await listEventTypeOptions(db, { userId, teamId });
  return (
    <PageFrame
      kind="form"
      header={<PageHeader crumbs={[...place.crumbs, { label: t("crumb") }]} />}
      footer={<SaveFooter form={ROUTING_FORM_ID} label={t("save")} dirty={null} cancel={{ href: place.listHref, label: t("cancel") }} />}
    >
      <RoutingFormBuilder
        view="all"
        initial={DEFAULT_ROUTING_FORM}
        eventTypes={eventTypes}
        action={createRoutingFormAction.bind(null, teamId)}
      />
    </PageFrame>
  );
}
