"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { FormField } from "@/components/form-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth/client";
import { OIDC_PROVIDER_ID } from "@/lib/auth/oidc";
import { useServerText } from "@/lib/i18n/server-text-client";
import { withLangParam } from "@/lib/i18n/links";

type Status = { tone: "error" | "success"; message: string } | null;

export function StatusAlert({ status }: { status: NonNullable<Status> }) {
  return (
    <Alert variant={status.tone === "error" ? "destructive" : "success"}>
      <AlertDescription>{status.message}</AlertDescription>
    </Alert>
  );
}

export function AuthCardHeader({ title, description }: { title: string; description?: string }) {
  return (
    <CardHeader>
      <CardTitle>
        <h1 data-type-exception className="text-xl font-semibold">{title}</h1>
      </CardTitle>
      {description && <CardDescription>{description}</CardDescription>}
    </CardHeader>
  );
}

const formValue = (event: FormEvent<HTMLFormElement>, name: string) =>
  String(new FormData(event.currentTarget).get(name) ?? "");

/** Better Auth error codes we show in the page's language; other codes show the server's text through the server-text table. */
const ERROR_KEYS = {
  EMAIL_NOT_VERIFIED: "emailNotVerified",
  PROVIDER_NOT_FOUND: "providerNotFound",
  INVALID_EMAIL_OR_PASSWORD: "invalidEmailOrPassword",
  USER_ALREADY_EXISTS: "userExists",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "userAlreadyExists",
  PASSWORD_TOO_SHORT: "passwordTooShort",
  PASSWORD_TOO_LONG: "passwordTooLong",
  INVALID_TOKEN: "invalidToken",
  INVALID_EMAIL: "invalidEmail",
  SSO_PROVIDER_NOT_FOUND: "ssoNotFound",
} as const;

type AuthError = { status?: number; message?: string; code?: string } | null;

function useErrorMessage(): (error: AuthError) => string {
  const t = useTranslations("auth.errors");
  const st = useServerText();
  return (error) => {
    if (!error) return t("generic");
    // Better Auth words an unverified email other than a 403 differently; only the 403 got our sentence.
    const mapped = error.code === "EMAIL_NOT_VERIFIED" && error.status !== 403 ? null : error.code;
    const key = mapped && Object.hasOwn(ERROR_KEYS, mapped) ? ERROR_KEYS[mapped as keyof typeof ERROR_KEYS] : null;
    if (key) return t(key);
    if (error.status === 429) return error.message ? st(error.message) : t("tooManyRequests");
    return error.message ? st(error.message) : t("generic");
  };
}

/** Keeps the visitor's `?lang=` on in-site links. */
export function useLangHref(): (href: string) => string {
  const lang = useSearchParams().get("lang");
  return (href) => withLangParam(href, lang);
}

function useSubmit() {
  const t = useTranslations("auth.errors");
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const run = async (action: () => Promise<Status>) => {
    setPending(true);
    setStatus(null);
    try {
      setStatus(await action());
    } catch {
      setStatus({ tone: "error", message: t("network") });
    } finally {
      setPending(false);
    }
  };
  return { pending, status, run };
}

export type SocialProvider = "google" | "microsoft";
// Provider brand names are not translated.
export const PROVIDER_LABELS: Record<SocialProvider, string> = { google: "Google", microsoft: "Microsoft" };

/** The instance's OpenID Connect provider (AUTH-007); `name` labels its button. */
export type SingleSignOn = { name: string };

type SignInOptions = {
  providers: SocialProvider[];
  sso?: SingleSignOn | null;
  /** At least one SAML identity provider exists (ADR-0020): "Sign in with SSO" asks for the work email. */
  saml?: boolean;
  /** False with OIDC_ONLY: only the provider buttons are shown. */
  emailSignIn?: boolean;
};

/**
 * SAML sign-in (ADR-0020): the work email picks the identity provider by its domain; the browser
 * then goes to that provider, which posts back to MeetPad. Failures return to /login with a code.
 */
function SamlSignIn({ next, onBack }: { next: string; onBack: () => void }) {
  const t = useTranslations("auth");
  const errorMessage = useErrorMessage();
  const { pending, status, run } = useSubmit();
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = formValue(event, "email");
    return run(async () => {
      const { data, error } = await authClient.$fetch<{ url: string }>("/sign-in/sso", {
        method: "POST",
        body: { email, providerType: "saml", callbackURL: next, errorCallbackURL: "/login" },
      });
      if (error || !data?.url) return { tone: "error", message: errorMessage(error) };
      window.location.href = data.url;
      return null;
    });
  };
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3" data-testid="sso-form">
      <FormField tone="public" label={t("login.sso.email")} htmlFor="sso-email">
        <Input id="sso-email" name="email" type="email" autoComplete="email" required autoFocus aria-describedby="sso-email-hint" />
      </FormField>
      <p id="sso-email-hint" className="-mt-1 text-xs text-muted-foreground">{t("login.sso.hint")}</p>
      {status && <StatusAlert status={status} />}
      <div className="flex gap-2">
        <Button type="button" variant="ghost" onClick={onBack} disabled={pending}>
          {t("login.sso.back")}
        </Button>
        <Button type="submit" disabled={pending} className="flex-1">
          {pending && <Spinner />}
          {t("login.sso.continue")}
        </Button>
      </div>
    </form>
  );
}

/** "or" between the provider buttons and the form below them. */
export function OrDivider() {
  const t = useTranslations("auth.providers");
  return (
    <div className="my-2 flex items-center gap-3 text-xs text-muted-foreground">
      <Separator className="flex-1" /> {t("or")} <Separator className="flex-1" />
    </div>
  );
}

function SocialButtons({ providers, sso, saml = false, emailSignIn = true, next = "/home" }: SignInOptions & { next?: string }) {
  const t = useTranslations("auth.providers");
  const errorMessage = useErrorMessage();
  const { pending, status, run } = useSubmit();
  const [samlOpen, setSamlOpen] = useState(false);
  if (providers.length === 0 && !sso && !saml) return null;
  // Errors from the provider's callback come back to the sign-in page (see app/(auth)/login).
  const signIn = (provider: string) =>
    run(async () => {
      const { error } = await authClient.signIn.social({ provider, callbackURL: next, errorCallbackURL: "/login" });
      return error ? { tone: "error", message: errorMessage(error) } : null;
    });
  return (
    <div className="flex flex-col gap-2">
      {sso && (
        <Button type="button" variant="outline" disabled={pending} onClick={() => signIn(OIDC_PROVIDER_ID)}>
          {t("sso", { name: sso.name })}
        </Button>
      )}
      {providers.map((provider) => (
        <Button key={provider} type="button" variant="outline" disabled={pending} onClick={() => signIn(provider)}>
          {t("social", { provider: PROVIDER_LABELS[provider] })}
        </Button>
      ))}
      {saml &&
        (samlOpen ? (
          <SamlSignIn next={next} onBack={() => setSamlOpen(false)} />
        ) : (
          <Button type="button" variant="outline" disabled={pending} onClick={() => setSamlOpen(true)}>
            {t("saml")}
          </Button>
        ))}
      {status && <StatusAlert status={status} />}
      {emailSignIn && (
        <OrDivider />
      )}
    </div>
  );
}

/** `emailLinkFirst`: opens on the email link, for an organization whose people start without a password. */
export function LoginForm({ providers, sso, saml, emailSignIn = true, emailLinkFirst = false, next = "/home" }: SignInOptions & { emailLinkFirst?: boolean; next?: string }) {
  const router = useRouter();
  const t = useTranslations("auth");
  const errorMessage = useErrorMessage();
  const langHref = useLangHref();
  const [mode, setMode] = useState<"password" | "magic">(emailLinkFirst ? "magic" : "password");
  const { pending, status, run } = useSubmit();

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = formValue(event, "email");
    if (mode === "magic") {
      return run(async () => {
        const { error } = await authClient.signIn.magicLink({ email, callbackURL: next });
        return error
          ? { tone: "error", message: errorMessage(error) }
          : { tone: "success", message: t("login.magicSent") };
      });
    }
    return run(async () => {
      const { data, error } = await authClient.signIn.email({ email, password: formValue(event, "password"), callbackURL: next });
      if (error) return { tone: "error", message: errorMessage(error) };
      // Two-factor on: the password was right, the code comes next (app/(auth)/two-factor).
      if (data && "twoFactorRedirect" in data && data.twoFactorRedirect) {
        router.push(langHref(`/two-factor?next=${encodeURIComponent(next)}`));
        return null;
      }
      router.push(next);
      router.refresh();
      return null;
    });
  };

  return (
    <Card>
      <AuthCardHeader title={t("login.title")} description={t("login.description")} />
      <CardContent className="flex flex-col gap-5">
        <SocialButtons providers={providers} sso={sso} saml={saml} emailSignIn={emailSignIn} next={next} />
        {emailSignIn && (
          <>
            <form onSubmit={onSubmit} className="flex flex-col gap-4">
              <FormField tone="public" label={t("fields.email")} htmlFor="email">
                <Input id="email" name="email" type="email" autoComplete="email" required />
              </FormField>
              {mode === "password" && (
                <FormField tone="public" label={t("fields.password")} htmlFor="password">
                  <Input id="password" name="password" type="password" autoComplete="current-password" required />
                </FormField>
              )}
              {status && <StatusAlert status={status} />}
              <Button type="submit" disabled={pending} className="w-full">
                {pending && <Spinner />}
                {pending ? t("login.pending") : mode === "password" ? t("login.submit") : t("login.magicSubmit")}
              </Button>
            </form>
            <div className="flex flex-col items-center gap-1 text-center text-sm">
              <Button type="button" variant="link" className="text-muted-foreground" onClick={() => setMode(mode === "password" ? "magic" : "password")}>
                {mode === "password" ? t("login.useMagicLink") : t("login.usePassword")}
              </Button>
              <Button asChild variant="link" className="text-muted-foreground">
                <Link href={langHref("/forgot-password")}>{t("login.forgot")}</Link>
              </Button>
              <p className="text-muted-foreground">
                {t("login.noAccount")}{" "}
                <Link href={langHref("/signup")} className="font-medium text-foreground underline-offset-4 hover:underline">
                  {t("login.signUp")}
                </Link>
              </p>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function SignupForm({ providers, sso, emailSignIn = true }: SignInOptions) {
  const router = useRouter();
  const t = useTranslations("auth");
  const errorMessage = useErrorMessage();
  const langHref = useLangHref();
  const { pending, status, run } = useSubmit();

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = formValue(event, "email");
    return run(async () => {
      const { error } = await authClient.signUp.email({
        name: formValue(event, "name"),
        email,
        password: formValue(event, "password"),
        callbackURL: "/home",
      });
      if (error) return { tone: "error", message: errorMessage(error) };
      router.push(langHref(`/check-email?email=${encodeURIComponent(email)}`));
      return null;
    });
  };

  return (
    <Card>
      <AuthCardHeader title={t("signup.title")} description={t("signup.description")} />
      <CardContent className="flex flex-col gap-5">
        <SocialButtons providers={providers} sso={sso} emailSignIn={emailSignIn} />
        {emailSignIn && (
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <FormField tone="public" label={t("fields.name")} htmlFor="name">
              <Input id="name" name="name" autoComplete="name" required maxLength={100} />
            </FormField>
            <FormField tone="public" label={t("fields.email")} htmlFor="email">
              <Input id="email" name="email" type="email" autoComplete="email" required />
            </FormField>
            <FormField tone="public" label={t("fields.password")} htmlFor="password" hint={t("fields.passwordHint")}>
              <Input id="password" name="password" type="password" autoComplete="new-password" minLength={10} required />
            </FormField>
            {status && <StatusAlert status={status} />}
            <Button type="submit" disabled={pending} className="w-full">
              {pending && <Spinner />}
              {pending ? t("signup.pending") : t("signup.submit")}
            </Button>
          </form>
        )}
        <p className="text-center text-sm text-muted-foreground">
          {t("signup.haveAccount")}{" "}
          <Link href={langHref("/login")} className="font-medium text-foreground underline-offset-4 hover:underline">
            {t("signup.signIn")}
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}

export function ForgotPasswordForm() {
  const t = useTranslations("auth");
  const errorMessage = useErrorMessage();
  const langHref = useLangHref();
  const { pending, status, run } = useSubmit();
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = formValue(event, "email");
    return run(async () => {
      const { error } = await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
      return error
        ? { tone: "error", message: errorMessage(error) }
        : { tone: "success", message: t("forgot.sent") };
    });
  };
  return (
    <Card>
      <AuthCardHeader title={t("forgot.title")} description={t("forgot.description")} />
      <CardContent className="flex flex-col gap-5">
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <FormField tone="public" label={t("fields.email")} htmlFor="email">
            <Input id="email" name="email" type="email" autoComplete="email" required />
          </FormField>
          {status && <StatusAlert status={status} />}
          <Button type="submit" disabled={pending} className="w-full">
            {pending && <Spinner />}
            {t("forgot.submit")}
          </Button>
        </form>
        <Button asChild variant="link" className="self-center text-muted-foreground">
          <Link href={langHref("/login")}>{t("forgot.back")}</Link>
        </Button>
      </CardContent>
    </Card>
  );
}

export function ResetPasswordForm({ token }: { token: string | null }) {
  const router = useRouter();
  const t = useTranslations("auth");
  const errorMessage = useErrorMessage();
  const langHref = useLangHref();
  const { pending, status, run } = useSubmit();
  if (!token) return <StatusAlert status={{ tone: "error", message: t("reset.invalidLink") }} />;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    return run(async () => {
      const { error } = await authClient.resetPassword({ token, newPassword: formValue(event, "password") });
      if (error) return { tone: "error", message: errorMessage(error) };
      router.push(langHref("/login?reset=1"));
      return null;
    });
  };
  return (
    <Card>
      <AuthCardHeader title={t("reset.title")} />
      <CardContent>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <FormField tone="public" label={t("fields.newPassword")} htmlFor="password" hint={t("fields.passwordHint")}>
            <Input id="password" name="password" type="password" autoComplete="new-password" minLength={10} required />
          </FormField>
          {status && <StatusAlert status={status} />}
          <Button type="submit" disabled={pending} className="w-full">
            {pending && <Spinner />}
            {t("reset.submit")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
