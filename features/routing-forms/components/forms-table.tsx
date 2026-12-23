import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "@/lib/cn";
import { routeLabels, type Say, type Titles } from "../overview";
import { formHref } from "../paths";
import type { RoutingOverview } from "../server/overview";
import type { FormListItem } from "../server/service";
import { AcceptingSwitch } from "./accepting-switch";
import { FormRowMenu } from "./delete-form-button";

/** The forms table's columns: form, routes to, responses in 30 days, accepting, ⋮. */
const COLS = "medium:grid medium:grid-cols-[minmax(0,1.3fr)_minmax(0,1.2fr)_150px_80px_28px] medium:items-center medium:gap-3";

/** Ten bars, one per 3 days; empty buckets show as a short pale bar. */
function Sparkline({ values, label }: { values: readonly number[]; label: string }) {
  const max = Math.max(1, ...values);
  return (
    <div role="img" aria-label={label} className="flex h-5 items-end gap-[3px]">
      {values.map((v, i) => (
        <span
          // Positional buckets: the index is the identity.
          key={i}
          className={cn("w-1.5 rounded-[2px]", v > 0 ? "bg-highlight" : "bg-highlight-border")}
          style={{ height: `${Math.max(3, Math.round((v / max) * 18))}px` }}
        />
      ))}
    </div>
  );
}

type T = Awaited<ReturnType<typeof getTranslations<"routingForms">>>;

function FormRow({ form, titles, trend, appUrl, t, say }: { form: FormListItem; titles: Titles; trend: readonly number[]; appUrl: string; t: T; say: Say }) {
  const total = trend.reduce((a, b) => a + b, 0);
  const path = `/forms/${form.id}`;
  const meta = t("table.questions", { count: form.fields.length });
  return (
    // On a phone the name and ⋮ share the first line; the rest stacks under them.
    <li className={cn("grid min-h-14 grid-cols-[minmax(0,1fr)_28px] gap-x-3 gap-y-2 border-b border-border px-2 py-2", COLS)}>
      <div className="flex min-w-0 flex-col">
        <Link href={formHref(form)} className="w-fit max-w-full text-sm font-medium break-words text-foreground underline-offset-4 hover:underline">
          {form.name}
        </Link>
        <span className="text-xs text-muted-foreground">{meta}</span>
      </div>
      <div className="flex min-w-0 flex-wrap gap-1.5 max-medium:col-span-2">
        <span className="sr-only">{t("table.routesTo")}</span>
        {routeLabels(form, titles, say).map((label) => (
          <span key={label} className="inline-flex min-h-[22px] max-w-full items-center rounded-[11px] bg-muted px-2 py-0.5 text-xs font-medium break-words text-foreground">
            {label}
          </span>
        ))}
      </div>
      {/* On a phone the columns' headings are hidden: the count says what it counts, like Accepting's line below. */}
      <div data-count className="flex items-center justify-between gap-3 max-medium:col-span-2 medium:justify-start">
        <span aria-hidden className="text-sm text-muted-foreground medium:hidden">{t("table.colResponses")}</span>
        <span className="flex items-center gap-3">
          <span aria-hidden className="w-8 text-sm font-medium tabular-nums max-medium:w-auto">
            {total}
          </span>
          <Sparkline values={trend} label={t("table.trend", { count: total, steps: trend.join(", ") })} />
        </span>
      </div>
      <div className="flex items-center justify-between gap-3 max-medium:col-span-2 medium:block">
        <span className="text-sm text-muted-foreground medium:hidden">{t("table.acceptingMobile")}</span>
        <AcceptingSwitch formId={form.id} name={form.name} accepting={!form.disabled} />
      </div>
      <div data-row-menu className="flex justify-end max-medium:col-start-2 max-medium:row-start-1">
        <FormRowMenu formId={form.id} name={form.name} url={`${appUrl}${path}`} responsesHref={formHref(form, "responses")} />
      </div>
    </li>
  );
}

/** One owner's part of the overview: a person's own forms (`null`) or one team's. */
export function formsOf(overview: Pick<RoutingOverview, "forms" | "titles" | "trend">, teamId: string | null): Pick<RoutingOverview, "forms" | "titles" | "trend"> {
  const forms = overview.forms.filter((f) => f.teamId === teamId);
  return {
    forms,
    titles: overview.titles,
    trend: Object.fromEntries(forms.flatMap((f) => (overview.trend[f.id] ? [[f.id, overview.trend[f.id]!]] : []))),
  };
}

/**
 * One owner's routing forms as a bare table (RTE-001): a person's own on Routing forms, a team's
 * on the team page. `label` names the list for assistive technology.
 */
export async function FormsTable({
  forms,
  titles,
  trend,
  appUrl,
  label,
}: {
  forms: readonly FormListItem[];
  titles: Titles;
  trend: Readonly<Record<string, number[]>>;
  appUrl: string;
  label: string;
}) {
  const [t, say] = await Promise.all([getTranslations("routingForms"), getTranslations("routingForms.text")]);
  return (
    <section aria-label={label}>
      <div aria-hidden data-list-head className={cn("hidden h-8 border-b border-border px-2 text-xs font-medium text-muted-foreground", COLS)}>
        <span>{t("table.colForm", { count: forms.length })}</span>
        <span>{t("table.colRoutes")}</span>
        <span>{t("table.colResponses")}</span>
        <span>{t("table.colAccepting")}</span>
        <span />
      </div>
      <ul>
        {forms.map((form) => (
          <FormRow key={form.id} form={form} titles={titles} trend={trend[form.id] ?? []} appUrl={appUrl} t={t} say={say} />
        ))}
      </ul>
    </section>
  );
}
