"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useActionState } from "react";
import { FormField } from "@/components/form-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { MAX_INVITE_EMAILS } from "@/features/admin-users/schemas";
import { AuthCardHeader } from "@/features/auth/components/auth-forms";
import { CaldavForm } from "@/features/calendars/components/connect-forms";
import { type ActionState, idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import { TEMPLATES, WELCOME_STEPS, welcomeHref, type WelcomeStep } from "../onboarding";
import { chooseTemplateAction, inviteTeammatesAction } from "../server/onboarding-actions";
import { SeatBillNote } from "@/features/billing/components/seat-bill-note";
import type { SeatBill } from "@/features/billing/server/seat-note";

const afterStep = (step: WelcomeStep): string => {
  const next = WELCOME_STEPS[WELCOME_STEPS.indexOf(step) + 1];
  return next ? welcomeHref(next) : "/home";
};

/** One step's card: where in the steps it is, what it is for, its form, and the way past it. */
function Step({ step, children }: { step: WelcomeStep; children: ReactNode }) {
  const t = useTranslations("welcome");
  return (
    <Card data-welcome={step}>
      <AuthCardHeader title={t(`${step}.title`)} description={t(`${step}.description`)} />
      <CardContent className="flex flex-col gap-5">
        {children}
        <div className="flex items-center justify-between gap-4 text-[13px] text-muted-foreground">
          <span>{t("progress", { step: WELCOME_STEPS.indexOf(step) + 1, steps: WELCOME_STEPS.length })}</span>
          <Link href={afterStep(step)} className="flex min-h-11 items-center underline-offset-4 hover:underline">
            {t("skip")}
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}

function Problem({ state }: { state: ActionState }) {
  const st = useServerText();
  if (state.status !== "error" || !state.message || state.fieldErrors) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{st(state.message)}</AlertDescription>
    </Alert>
  );
}

export type CalendarProblem = "denied" | "state" | "not_configured" | "connect_failed";

export function CalendarStep({ providers, connected, other, problem }: { providers: { id: string; name: string }[]; connected: string[]; other: boolean; problem: CalendarProblem | null }) {
  const t = useTranslations("welcome.calendar");
  const router = useRouter();
  if (connected.length > 0) {
    return (
      <Step step="calendar">
        <Alert variant="success">
          <AlertDescription>{t("connected", { name: [...new Set(connected)].join(", ") })}</AlertDescription>
        </Alert>
        <Button asChild className="w-full">
          <Link href={afterStep("calendar")}>{t("next")}</Link>
        </Button>
      </Step>
    );
  }
  return (
    <Step step="calendar">
      {problem && (
        <Alert variant="destructive">
          <AlertDescription>{t(`problems.${problem}`)}</AlertDescription>
        </Alert>
      )}
      {other ? (
        <>
          <CaldavForm id="welcome-caldav" onConnected={() => router.push(afterStep("calendar"))} />
          <Button type="submit" form="welcome-caldav" className="w-full">
            {t("connect")}
          </Button>
          {providers.length > 0 && (
            <Button asChild variant="link" className="text-muted-foreground">
              <Link href={welcomeHref("calendar")}>{t("back")}</Link>
            </Button>
          )}
        </>
      ) : (
        <div className="flex flex-col gap-2">
          {providers.map((provider) => (
            <Button key={provider.id} asChild variant="outline">
              {/* A plain link: it leaves the app for the provider. */}
              <a href={`/api/integrations/${provider.id}/connect?from=welcome`}>{t("connectProvider", { name: provider.name })}</a>
            </Button>
          ))}
          <Button asChild variant="outline">
            <Link href={`${welcomeHref("calendar")}&how=caldav`}>{t("other")}</Link>
          </Button>
        </div>
      )}
    </Step>
  );
}

/** `username`: a suggestion for the person's own address, or null when they have one already. */
export function EventStep({ username, host }: { username: string | null; host: string }) {
  const t = useTranslations("welcome");
  const st = useServerText();
  const [state, action, pending] = useActionState<ActionState, FormData>(chooseTemplateAction, idle);
  const usernameError = st(state.fieldErrors?.username);
  return (
    <Step step="event">
      <form action={action} onSubmit={submitWithoutReset(action)} className="flex flex-col gap-4">
        <RadioGroup name="template" defaultValue={TEMPLATES[0].id} aria-label={t("event.title")} className="gap-2">
          {TEMPLATES.map(({ id, minutes }) => (
            <label key={id} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 text-sm">
              <RadioGroupItem value={id} className="mt-0.5" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">{t("event.option", { title: t(`templates.${id}.title`), minutes })}</span>
                <span className="text-[13px] text-muted-foreground">{t(`templates.${id}.description`)}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
        {username !== null && (
          <FormField tone="public" label={t("event.link")} htmlFor="username" error={usernameError} hint={t("event.linkHint")}>
            <InputGroup>
              <InputGroupAddon>
                <InputGroupText>{`${host}/`}</InputGroupText>
              </InputGroupAddon>
              <InputGroupInput
                id="username"
                name="username"
                required
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={32}
                defaultValue={username}
                aria-invalid={usernameError ? true : undefined}
                aria-describedby={usernameError ? "username-error" : undefined}
              />
            </InputGroup>
          </FormField>
        )}
        <Problem state={state} />
        <Button type="submit" disabled={pending} className="w-full">
          {pending && <Spinner />}
          {t("event.submit")}
        </Button>
      </form>
    </Step>
  );
}

/** `bill`: what one more account does to the bill (`addedSeatBill`). */
export function InviteStep({ bill = null }: { bill?: SeatBill | null }) {
  const t = useTranslations("welcome.invite");
  const st = useServerText();
  const [state, action, pending] = useActionState<ActionState, FormData>(inviteTeammatesAction, idle);
  const error = st(state.fieldErrors?.emails);
  return (
    <Step step="invite">
      <form action={action} onSubmit={submitWithoutReset(action)} className="flex flex-col gap-4">
        <FormField tone="public" label={t("emails")} htmlFor="emails" error={error} hint={t("hint", { max: MAX_INVITE_EMAILS })}>
          <Textarea
            id="emails"
            name="emails"
            required
            rows={4}
            maxLength={10_000}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "emails-error" : undefined}
          />
        </FormField>
        <SeatBillNote bill={bill} way="invite" />
        <Problem state={state} />
        <Button type="submit" disabled={pending} className="w-full">
          {pending && <Spinner />}
          {t("submit")}
        </Button>
      </form>
    </Step>
  );
}
