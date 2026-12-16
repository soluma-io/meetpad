"use client";

import { useTranslations } from "next-intl";
import { type ComponentProps, type ReactNode, useActionState, useEffect } from "react";
import { Banner } from "@/components/banner";
import { ConfigActions } from "@/components/config-fields";
import { ConfigSection } from "@/components/config-page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
import { type ActionState, idle } from "@/lib/actions";
import { type FormatPrefs, formatDateLong } from "@/lib/format";
import { useServerText } from "@/lib/i18n/server-text-client";
import { formatMoney } from "@/lib/payments/money";
import type { BillingInterval } from "@/lib/payments/stripe-billing";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import type { BillingView, Quote } from "../plan";
import { addBillingAction, manageBillingAction } from "../server/actions";

const ACTION_BUTTON = "h-8 font-normal max-medium:h-11 max-medium:w-full";

const BADGES: Record<BillingView["state"]["kind"], ComponentProps<typeof Badge>["variant"]> = {
  trial: "highlight",
  starts: "success",
  active: "success",
  payment_failed: "danger",
  ending: "warning",
  paused: "danger",
  free: "muted",
};

export type BillingPageProps = {
  view: BillingView;
  /** What Add billing would cost for `view.billed` seats. */
  prices: Quote;
  currency: string;
  minSeats: number;
  /** The interval chosen at sign-up or last time. */
  interval: BillingInterval;
  /** When the first payment would be due; null: at once. */
  chargedOn: number | null;
  /** False: this server has no keys for billing. */
  enabled: boolean;
  testMode: boolean;
  /** Back from Checkout, and the payment isn't known here yet: Stripe hasn't confirmed it, or can't be asked. */
  notice: "unconfirmed" | "outOfDate" | null;
  prefs: FormatPrefs;
};

/**
 * Settings > Billing (ADR-0024): where the organization's plan stands, its seats, and the two ways out
 * to Stripe: Checkout to add billing and the portal to manage it. Both are plain forms that post a
 * Server Action, so they work before JavaScript has loaded.
 */
export function BillingPage({ view, prices, currency, minSeats, interval, chargedOn, enabled, testMode, notice, prefs }: BillingPageProps) {
  const t = useTranslations("billing");
  const date = (at: number) => formatDateLong(at, prefs);
  useEffect(() => {
    // Back from Stripe with the browser's button, the page may be the one left behind, its button
    // still busy and its plan out of date.
    const reload = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", reload);
    return () => window.removeEventListener("pageshow", reload);
  }, []);
  return (
    <SettingsFrame>
      {notice && <Banner tone="info" title={t(`notice.${notice}`)} />}
      {!enabled && <Banner tone="info" title={t("off.title")}>{t("off.text")}</Banner>}

      <ConfigSection id="plan-heading" title={t("plan.title")}>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2" data-testid="billing-state">
            <span className="text-sm font-medium">{t("plan.name")}</span>
            <Badge variant={BADGES[view.state.kind]}>{t(`plan.badge.${view.state.kind}`)}</Badge>
            {testMode && <Badge variant="warning">{t("plan.testMode")}</Badge>}
          </div>
          <p className="text-sm">
            <Standing view={view} date={date} />
          </p>
        </div>
      </ConfigSection>

      <ConfigSection id="seats-heading" title={t("seats.title")} description={t("seats.description", { min: minSeats })}>
        <dl className="flex flex-wrap gap-x-10 gap-y-3">
          <Figure label={t("seats.used")} value={view.used} />
          {enabled && <Figure label={t("seats.billed")} value={view.billed} />}
        </dl>
        {view.canManage && !view.canAdd && <p className="text-sm text-muted-foreground">{t("seats.follows")}</p>}
      </ConfigSection>

      {view.canAdd && (
        <ConfigSection id="add-heading" title={t("add.title")} description={t("add.description")}>
          <BillingForm action={addBillingAction} label={t("add.button")} busy={t("add.opening")} primary>
            <fieldset className="flex flex-col gap-3">
              <legend className="sr-only">{t("add.legend")}</legend>
              <div className="grid gap-3 medium:grid-cols-2">
                <IntervalOption
                  value="monthly"
                  chosen={interval}
                  title={t("add.monthly")}
                  perSeat={t("add.perSeat", { price: formatMoney(prices.monthly.perSeat, currency, prefs.locale) })}
                  total={t("add.monthlyTotal", { total: formatMoney(prices.monthly.total, currency, prefs.locale), seats: view.billed })}
                />
                <IntervalOption
                  value="yearly"
                  chosen={interval}
                  title={t("add.yearly")}
                  perSeat={t("add.perSeat", { price: formatMoney(prices.yearly.perSeat, currency, prefs.locale) })}
                  total={t("add.yearlyTotal", { total: formatMoney(prices.yearly.total, currency, prefs.locale), seats: view.billed })}
                  saving={prices.yearly.saving > 0 ? t("add.saving", { saving: formatMoney(prices.yearly.saving, currency, prefs.locale) }) : undefined}
                />
              </div>
            </fieldset>
            <p className="text-sm text-muted-foreground">{chargedOn === null ? t("add.chargedNow") : t("add.chargedOn", { date: date(chargedOn) })}</p>
          </BillingForm>
        </ConfigSection>
      )}

      {view.canManage && (
        <ConfigSection id="manage-heading" title={t("manage.title")} description={t("manage.description")}>
          <BillingForm action={manageBillingAction} label={t("manage.button")} busy={t("manage.opening")} primary={!view.canAdd} />
        </ConfigSection>
      )}
    </SettingsFrame>
  );
}

/** One or two sentences: where the plan stands, and what comes next. */
function Standing({ view, date }: { view: BillingView; date: (at: number) => string }) {
  const t = useTranslations("billing.plan");
  const { state } = view;
  switch (state.kind) {
    case "trial":
      return t("trial", { days: state.daysLeft, date: date(state.endsAt) });
    case "starts":
      return state.at === null ? t("startsSoon") : t("starts", { date: date(state.at) });
    case "active":
      return state.nextAt === null ? t("activeNoDate") : t("active", { date: date(state.nextAt) });
    case "payment_failed":
      return t("paymentFailed");
    case "ending":
      return state.at === null ? t("endingSoon") : t("ending", { date: date(state.at) });
    case "paused":
      return `${view.canAdd ? t("pausedAdd") : t("pausedManage")} ${state.deleteAt === null ? t("kept") : t("deletedOn", { date: date(state.deleteAt) })}`;
    case "free":
      return t("free");
  }
}

function Figure({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium tabular-nums">{value}</dd>
    </div>
  );
}

function IntervalOption({ value, chosen, title, perSeat, total, saving }: {
  value: BillingInterval; chosen: BillingInterval; title: string; perSeat: string; total: string; saving?: string;
}) {
  return (
    <label className="flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border border-border p-3 text-sm has-checked:border-foreground has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
      <input type="radio" name="interval" value={value} defaultChecked={value === chosen} required className="mt-0.5 size-4 shrink-0 accent-foreground outline-none" />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="font-medium">{title}</span>
        <span>{perSeat}</span>
        <span className="text-muted-foreground">{total}</span>
        {saving && <span className="text-success">{saving}</span>}
      </span>
    </label>
  );
}

/** A form whose button leads to Stripe. An error is said under the button, which then works again. */
function BillingForm({ action: run, label, busy, primary, children }: {
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>; label: string; busy: string; primary: boolean; children?: ReactNode;
}) {
  const st = useServerText();
  const [state, action, pending] = useActionState<ActionState, FormData>(run, idle);
  return (
    <form action={action} onSubmit={submitWithoutReset(action)} className="flex flex-col gap-4">
      {children}
      <ConfigActions error={state.status === "error" && state.message && !pending ? st(state.message) : undefined}>
        <Button type="submit" variant={primary ? "default" : "outline"} className={ACTION_BUTTON} disabled={pending}>
          {pending && <Spinner />}
          {pending ? busy : label}
        </Button>
      </ConfigActions>
    </form>
  );
}
