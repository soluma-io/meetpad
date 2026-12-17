"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { type ReactNode, useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { AuthCardHeader, OrDivider, PROVIDER_LABELS, type SocialProvider, StatusAlert, useLangHref } from "@/features/auth/components/auth-forms";
import { FRONT_DOOR_PATH } from "@/lib/tenant/front-door-path";
import { checkSlugAction, codeAction, createAction, findAction, goAction, resendAction, restartAction, startAction } from "../server/actions";
import { SLUG_MAX, slugProblem, suggestSlug } from "../slug";
import type { FormState, SlugState } from "../state";
import type { Interval } from "../terms";

/**
 * The sign-up host's forms (ADR-0024), in the sign-in card. Each is a plain form posting a server
 * action, so it works before the page's script has loaded; the script adds the time zone, the
 * suggested address and its live check.
 */

const idle: FormState = {};
const noSubscription = () => () => {};
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** "" on the server and in the first render, so both agree. */
const useTimeZone = () => useSyncExternalStore(noSubscription, browserTimeZone, () => "");

function Submit({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <Button type="submit" disabled={pending} className="w-full">
      {pending && <Spinner />}
      {children}
    </Button>
  );
}

function Status({ state }: { state: FormState }) {
  if (state.error) return <StatusAlert status={{ tone: "error", message: state.error }} />;
  return state.notice ? <StatusAlert status={{ tone: "success", message: state.notice }} /> : null;
}

const invalid = (id: string, error: string | undefined) => (error ? { "aria-invalid": true, "aria-describedby": `${id}-error` } : {});

export function StartForm({ providers, plan, interval, description, legal, problem }: { providers: SocialProvider[]; plan: string; interval: Interval; description: string; legal: ReactNode; problem: string | null }) {
  const t = useTranslations("signup");
  const tp = useTranslations("auth.providers");
  const langHref = useLangHref();
  const timeZone = useTimeZone();
  const [state, action, pending] = useActionState(startAction, idle);
  const error = state.fieldErrors?.email;
  return (
    <Card>
      <AuthCardHeader title={t("start.title")} description={description} />
      <CardContent className="flex flex-col gap-5">
        {problem && !state.error && !error && <StatusAlert status={{ tone: "error", message: problem }} />}
        {providers.length > 0 && (
          <div className="flex flex-col gap-2">
            {providers.map((provider) => (
              <Button key={provider} asChild variant="outline">
                {/* A plain link: it leaves the app for the provider. */}
                <a href={langHref(`${FRONT_DOOR_PATH}/api/signup/${provider}?billing=${interval}${timeZone && `&tz=${encodeURIComponent(timeZone)}`}`)}>{tp("social", { provider: PROVIDER_LABELS[provider] })}</a>
              </Button>
            ))}
            <OrDivider />
          </div>
        )}
        <form action={action} noValidate className="flex flex-col gap-4">
          <input type="hidden" name="plan" value={plan} />
          <input type="hidden" name="billing" value={interval} />
          <input type="hidden" name="tz" value={timeZone} />
          <FormField tone="public" label={t("start.email")} htmlFor="email" error={error}>
            <Input id="email" name="email" type="email" autoComplete="email" required maxLength={254} defaultValue={state.values?.email} {...invalid("email", error)} />
          </FormField>
          <Status state={state} />
          <Submit pending={pending}>{t("start.submit")}</Submit>
        </form>
        {legal}
        <p className="text-center text-sm text-muted-foreground">
          {t("start.haveAccount")}{" "}
          <Link href={langHref(`${FRONT_DOOR_PATH}/login`)} className="font-medium text-foreground underline-offset-4 hover:underline">
            {t("start.signIn")}
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}

export function CodeForm({ email }: { email: string }) {
  const t = useTranslations("signup.code");
  const [state, action, pending] = useActionState(codeAction, idle);
  const [resent, resend, resending] = useActionState(resendAction, idle);
  const error = state.fieldErrors?.code;
  return (
    <Card>
      <AuthCardHeader title={t("title")} description={t("description", { email })} />
      <CardContent className="flex flex-col gap-5">
        <form action={action} noValidate className="flex flex-col gap-4">
          <FormField tone="public" label={t("label")} htmlFor="code" error={error} hint={t("hint")}>
            <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" required maxLength={12} autoFocus className="tracking-widest" {...invalid("code", error)} />
          </FormField>
          <Status state={state} />
          <Submit pending={pending}>{t("submit")}</Submit>
        </form>
        {/* Each answers on its own: a new code clears nothing typed above. */}
        <Status state={resent} />
        <div className="flex flex-wrap justify-center gap-x-4">
          <form action={resend}>
            <Button type="submit" variant="link" disabled={resending} className="px-0 text-muted-foreground">
              {t("resend")}
            </Button>
          </form>
          <form action={restartAction}>
            <Button type="submit" variant="link" className="px-0 text-muted-foreground">
              {t("restart")}
            </Button>
          </form>
        </div>
      </CardContent>
    </Card>
  );
}

const CHECK_AFTER_MS = 350;

/** The address's state while typing: the shape at once, whether it is free after a pause. */
function useSlugState(slug: string): SlugState | "checking" | null {
  const [answer, setAnswer] = useState<{ slug: string; state: SlugState } | null>(null);
  const latest = useRef(slug);
  const problem = slug ? slugProblem(slug) : null;
  useEffect(() => {
    latest.current = slug;
    if (!slug || slugProblem(slug)) return;
    const timer = setTimeout(async () => {
      const state = await checkSlugAction(slug).catch((): SlugState => "unknown");
      // Answers can arrive out of order: only the one for what is typed now counts.
      if (latest.current === slug) setAnswer({ slug, state });
    }, CHECK_AFTER_MS);
    return () => clearTimeout(timer);
  }, [slug]);
  if (!slug) return null;
  if (problem) return problem;
  return answer?.slug === slug ? answer.state : "checking";
}

export function OrganizationForm({ name, baseDomain, email }: { name: string; baseDomain: string; email: string }) {
  const t = useTranslations("signup.organization");
  const te = useTranslations("signup.errors.slug");
  const [state, action, pending] = useActionState(createAction, idle);
  const [organization, setOrganization] = useState("");
  // Null until they type one of their own: the address follows the name.
  const [typed, setTyped] = useState<string | null>(null);
  const slug = typed ?? suggestSlug(organization);
  const live = useSlugState(slug);
  const refused = state.values?.slug === slug ? state.fieldErrors?.slug : undefined;
  const problem = live === "short" || live === "invalid" || live === "reserved" || live === "taken" ? live : null;
  const error = refused ?? (problem && !(problem === "short" && typed === null) ? te(problem) : undefined);
  const hint = live === "free" ? t("free", { address: `${slug}.${baseDomain}` }) : live === "checking" ? t("checking") : t("addressHint");
  return (
    <Card>
      <AuthCardHeader title={t("title")} description={t("description", { email })} />
      <CardContent className="flex flex-col gap-5">
        <form action={action} noValidate className="flex flex-col gap-4">
          <FormField tone="public" label={t("yourName")} htmlFor="name" error={state.fieldErrors?.name}>
            <Input id="name" name="name" autoComplete="name" required maxLength={100} defaultValue={state.values?.name ?? name} {...invalid("name", state.fieldErrors?.name)} />
          </FormField>
          <FormField tone="public" label={t("name")} htmlFor="organization" error={state.fieldErrors?.organization}>
            <Input
              id="organization"
              name="organization"
              autoComplete="organization"
              required
              maxLength={100}
              value={organization}
              onChange={(event) => setOrganization(event.target.value)}
              {...invalid("organization", state.fieldErrors?.organization)}
            />
          </FormField>
          <FormField tone="public" label={t("address")} htmlFor="slug" error={error} hint={hint}>
            <InputGroup>
              <InputGroupInput
                id="slug"
                name="slug"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={SLUG_MAX}
                value={slug}
                onChange={(event) => setTyped(event.target.value.toLowerCase().replace(/\s/g, "-"))}
                {...invalid("slug", error)}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText>{`.${baseDomain}`}</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </FormField>
          <Status state={state} />
          <Submit pending={pending}>{pending ? t("pending") : t("submit")}</Submit>
        </form>
        <form action={restartAction} className="self-center">
          <Button type="submit" variant="link" className="px-0 text-muted-foreground">
            {t("restart")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

/** The organization exists already (the page was opened again, or signing in failed): one button into it. */
export function OpenForm({ organization, host }: { organization: string; host: string }) {
  const t = useTranslations("signup.open");
  const [state, action, pending] = useActionState(createAction, idle);
  return (
    <Card>
      <AuthCardHeader title={t("title", { organization })} description={t("description", { host })} />
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          <Status state={state} />
          <Submit pending={pending}>{t("submit")}</Submit>
        </form>
      </CardContent>
    </Card>
  );
}

export function FindForm({ baseDomain, problem }: { baseDomain: string; problem: string | null }) {
  const t = useTranslations("signup.login");
  const langHref = useLangHref();
  const [found, find, finding] = useActionState(findAction, idle);
  const [gone, go, going] = useActionState(goAction, idle);
  const emailError = found.fieldErrors?.email;
  const addressError = gone.fieldErrors?.address;
  return (
    <Card>
      <AuthCardHeader title={t("title")} description={t("description")} />
      <CardContent className="flex flex-col gap-5">
        {problem && !found.error && !found.notice && <StatusAlert status={{ tone: "error", message: problem }} />}
        <form action={find} noValidate className="flex flex-col gap-4">
          <FormField tone="public" label={t("email")} htmlFor="email" error={emailError}>
            <Input id="email" name="email" type="email" autoComplete="email" required maxLength={254} defaultValue={found.values?.email} {...invalid("email", emailError)} />
          </FormField>
          <Status state={found} />
          <Submit pending={finding}>{t("submit")}</Submit>
        </form>
        <OrDivider />
        <form action={go} noValidate className="flex flex-col gap-4">
          <FormField tone="public" label={t("address")} htmlFor="address" error={addressError}>
            <InputGroup>
              <InputGroupInput id="address" name="address" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={253} defaultValue={gone.values?.address} {...invalid("address", addressError)} />
              <InputGroupAddon align="inline-end">
                <InputGroupText>{`.${baseDomain}`}</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </FormField>
          <Status state={gone} />
          <Button type="submit" variant="outline" disabled={going} className="w-full">
            {going && <Spinner />}
            {t("go")}
          </Button>
        </form>
        <p className="text-center text-sm text-muted-foreground">
          {t("noAccount")}{" "}
          <Link href={langHref(FRONT_DOOR_PATH)} className="font-medium text-foreground underline-offset-4 hover:underline">
            {t("signUp")}
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
