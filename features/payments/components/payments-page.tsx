"use client";

import { CreditCard, KeyRound, Unplug } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, useTransition } from "react";
import { CONFIG_FIELD_CLASS, ConfigActions, ConfigField, DANGER_BUTTON_CLASS, ReadOnlySetting } from "@/components/config-fields";
import { ConfigSection } from "@/components/config-page";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { titleIn } from "@/features/bookings/event-name";
import { CopyButton } from "@/features/dashboard/components/copy-button";
import { type ActionState, idle } from "@/lib/actions";
import { cn } from "@/lib/cn";
import { type FormatPrefs, formatDateLong, formatTime } from "@/lib/format";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import { STRIPE_WEBHOOK_EVENTS } from "../schemas";
import { disconnectPaymentsAction, savePaymentKeysAction } from "../server/actions";
import type { PaymentSettingsView } from "../server/config";
import type { PaymentToReview } from "../server/review";
import { paymentReview } from "../host-view";
import { MarkCheckedButton } from "./mark-checked-button";

export const PAYMENTS_HREF = "/settings/payments";
export const PAYMENT_KEYS_HREF = `${PAYMENTS_HREF}?sheet=keys`;

const ACTION_BUTTON = "h-8 font-normal max-medium:h-11 max-medium:w-full";
const FORM_ID = "payment-keys-form";

/**
 * Settings > Payments (PAY-001): the organization's Stripe account. Its state (connected or not, test
 * or live, keys from the environment or saved here), the webhook endpoint to add in Stripe with the
 * events it needs, and the keys' sheet. The keys themselves never reach this page, only their ends.
 * Above them, only while there are any, the payments Stripe charged at another amount than the price.
 */
export function PaymentsPage({
  view,
  webhookUrl,
  formerEndpoint = false,
  review = [],
  prefs,
}: {
  view: PaymentSettingsView;
  webhookUrl: string;
  /** The organization had an endpoint before each had its own (`default`): say until when the old URL works. */
  formerEndpoint?: boolean;
  review?: PaymentToReview[];
  prefs?: FormatPrefs;
}) {
  const t = useTranslations("payments");
  const connected = view.source !== null;
  return (
    <SettingsFrame>
      {review.length > 0 && prefs && <ReviewSection items={review} prefs={prefs} />}
      <ConfigSection id="stripe-heading" title={t("stripe.title")} description={t("stripe.description")}>
        <div className="flex flex-wrap items-center gap-2" data-testid="stripe-status">
          <Badge variant={connected ? "success" : "muted"}>{connected ? t("stripe.connected") : t("stripe.notConnected")}</Badge>
          {view.mode && <Badge variant={view.mode === "live" ? "highlight" : "warning"}>{view.mode === "live" ? t("stripe.live") : t("stripe.testMode")}</Badge>}
        </div>
        {view.source === "env" && (
          <ReadOnlySetting id="stripe-source" label={t("stripe.source")} value={t("stripe.fromEnv")} hint={t("stripe.fromEnvHint")} />
        )}
        {view.source === "settings" && (
          <>
            <ReadOnlySetting id="stripe-secret-hint" label={t("keys.secretKey")} value={view.secretKeyHint ?? ""} hint={t("stripe.savedHere")} />
            <ReadOnlySetting id="stripe-webhook-hint" label={t("keys.webhookSecret")} value={view.webhookSecretHint ?? ""} />
          </>
        )}
        {view.source !== "env" && <StripeActions connected={connected} />}
      </ConfigSection>

      <ConfigSection id="webhook-heading" title={t("webhook.title")} description={t("webhook.description")}>
        <ReadOnlySetting
          id="stripe-webhook-url"
          label={t("webhook.endpoint")}
          value={webhookUrl}
          code
          hint={formerEndpoint ? t("webhook.formerEndpoint") : undefined}
          action={
            <CopyButton value={webhookUrl} variant="outline" className="h-8 shrink-0 max-medium:h-10" copiedMessage={t("webhook.copied")}>
              {t("webhook.copy")}
            </CopyButton>
          }
        />
        <div className="flex flex-col gap-1.5">
          <span id="stripe-events-label" className="text-xs text-muted-foreground">{t("webhook.events")}</span>
          <ul aria-labelledby="stripe-events-label" className="flex flex-col gap-1 rounded-md border border-border p-3">
            {STRIPE_WEBHOOK_EVENTS.map((event) => (
              <li key={event} className="font-mono text-xs">{event}</li>
            ))}
          </ul>
        </div>
      </ConfigSection>
    </SettingsFrame>
  );
}

/**
 * "To review": each payment with what was charged and the price, its booking (or that it was
 * deleted), the id to look up in Stripe, and "Mark as checked".
 */
function ReviewSection({ items, prefs }: { items: PaymentToReview[]; prefs: FormatPrefs }) {
  const t = useTranslations("payments.review");
  const words = useTranslations("bookings");
  const locale = useLocale();
  return (
    <ConfigSection id="review-heading" title={t("title")} description={t("description")}>
      <ul aria-labelledby="review-heading" className="flex flex-col rounded-md border border-border" data-testid="payments-to-review">
        {items.map((p) => {
          const money = paymentReview({ ...p, reviewedAt: null }, locale);
          const b = p.booking;
          return (
            <li key={p.id} className="flex flex-col gap-2 border-b border-border p-3 text-sm last:border-b-0">
              <span className="font-medium">
                {b
                  ? t("booking", { title: titleIn(b, words), host: b.hostName, date: formatDateLong(b.startAt.getTime(), prefs), time: formatTime(b.startAt.getTime(), prefs) })
                  : t("bookingDeleted")}
              </span>
              {money && <span>{money.known ? t("charged", { charged: money.charged, price: money.price }) : t("chargedUnknown", { price: money.price })}</span>}
              {p.stripeId && <span className="font-mono text-xs text-muted-foreground">{p.stripeId}</span>}
              <div className="flex flex-wrap items-start gap-2 max-medium:flex-col max-medium:items-stretch">
                {b && (
                  <Button asChild variant="outline" className={ACTION_BUTTON}>
                    <Link href={`/bookings?booking=${encodeURIComponent(b.uid)}`}>{t("openBooking")}</Link>
                  </Button>
                )}
                <MarkCheckedButton paymentId={p.id} />
              </div>
            </li>
          );
        })}
      </ul>
    </ConfigSection>
  );
}

/** "Connect Stripe" (or "Change keys") opens the keys' sheet; "Disconnect" asks first. */
function StripeActions({ connected }: { connected: boolean }) {
  const t = useTranslations("payments");
  const st = useServerText();
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const disconnect = () =>
    startTransition(async () => {
      const state = await disconnectPaymentsAction();
      setError(state.status === "error" ? st(state.message) : undefined);
      if (state.status === "success") router.refresh();
    });
  return (
    <ConfigActions error={error}>
      <Button asChild variant="outline" className={ACTION_BUTTON}>
        <Link href={PAYMENT_KEYS_HREF} scroll={false}>
          <KeyRound aria-hidden />
          {connected ? t("stripe.changeKeys") : t("stripe.connect")}
        </Link>
      </Button>
      {connected && (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="outline" className={cn(DANGER_BUTTON_CLASS, ACTION_BUTTON)} disabled={pending}>
              {pending ? <Spinner /> : <Unplug aria-hidden />}
              {t("stripe.disconnect")}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("disconnect.title")}</AlertDialogTitle>
              <AlertDialogDescription>{t("disconnect.body")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="h-8 rounded-md">{t("disconnect.cancel")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" className="h-8 rounded-md" onClick={disconnect}>
                {t("disconnect.confirm")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </ConfigActions>
  );
}

/**
 * The keys' sheet: the secret key and the webhook signing secret, both hidden as typed. "Save" in
 * the footer (Mod+Enter); saving closes the sheet. The fields start empty: a saved key is never sent back.
 */
export function PaymentKeysSheet({ connected }: { connected: boolean }) {
  const t = useTranslations("payments.keys");
  const st = useServerText();
  const router = useRouter();
  const [state, action] = useActionState<ActionState, FormData>(savePaymentKeysAction, idle);
  const [values, setValues] = useState({ secretKey: "", webhookSecret: "" });
  const errors = state.fieldErrors ?? {};
  useEffect(() => {
    if (state.status === "success") router.replace(PAYMENTS_HREF, { scroll: false });
  }, [state, router]);
  const field = (name: "secretKey" | "webhookSecret", id: string, placeholder: string, hint: string) => (
    <ConfigField name={id} label={t(name)} hint={hint} error={errors[name] ? st(errors[name]) : undefined}>
      <Input
        id={id}
        type="password"
        autoComplete="off"
        spellCheck={false}
        required
        maxLength={255}
        placeholder={placeholder}
        className={CONFIG_FIELD_CLASS}
        value={values[name]}
        aria-invalid={errors[name] ? true : undefined}
        aria-describedby={errors[name] ? `${id}-error` : `${id}-hint`}
        onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
      />
    </ConfigField>
  );
  return (
    <ShellSheet
      icon={CreditCard}
      title={connected ? t("changeTitle") : t("title")}
      closeHref={PAYMENTS_HREF}
      footer={{ action: <SheetAction form={FORM_ID}>{t("save")}</SheetAction> }}
    >
      <form id={FORM_ID} action={action} onSubmit={submitWithoutReset(action)} className="flex flex-col gap-4">
        <input type="hidden" name="payload" value={JSON.stringify(values)} />
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
        {field("secretKey", "stripe-secret-key", "sk_test_…", t("secretKeyHint"))}
        {field("webhookSecret", "stripe-webhook-secret", "whsec_…", t("webhookSecretHint"))}
        {state.status === "error" && state.message && (
          <Alert variant="destructive">
            <AlertDescription>{st(state.message)}</AlertDescription>
          </Alert>
        )}
      </form>
    </ShellSheet>
  );
}
