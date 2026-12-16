import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { LoginForm } from "@/features/auth/components/auth-forms";
import { getDb } from "@/db/client";
import { singleSignOn, visibleSocialProviders } from "@/features/auth/server/queries";
import { currentHostedState } from "@/features/hosted/server/account";
import { organizationEnv } from "@/features/instance/server/service";
import { hasSamlProvider } from "@/features/sso/server/lookup";
import { getSession } from "@/lib/auth/session";
import { requestTime } from "@/lib/clock";
import { getEnv } from "@/lib/env";
import { safeRedirectPath } from "@/lib/security/redirect";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("auth.metadata"))("login") };
}

/**
 * `?error=` codes: ours, and the ones Better Auth sends back from an OAuth callback. Only these
 * fixed texts are shown; a provider's error description is never echoed.
 */
const ERRORS = {
  disabled: "disabled",
  ACCOUNT_DISABLED: "disabled",
  SIGNUP_DISABLED: "signupsClosed",
  signup_disabled: "signupsClosed",
  INVITE_REQUIRED: "inviteRequired",
  account_not_linked: "accountNotLinked",
  email_not_found: "emailNotFound",
  // ADR-0023: the identity provider's account belongs to another organization than this host's.
  organization_mismatch: "organizationMismatch",
  // SAML sign-in (ADR-0020): the domain check, then the plugin's own failure codes.
  SSO_DOMAIN_MISMATCH: "ssoDomainMismatch",
  saml_error: "ssoFailed",
  invalid_saml_response: "ssoFailed",
  replay_detected: "ssoFailed",
  unsolicited_response: "ssoUnsolicited",
  invalid_state: "ssoFailed",
} as const;

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  // `next` comes from proxy.ts; only same-origin paths are honored (no open redirect).
  const next = safeRedirectPath(params.next);
  const session = await getSession();
  // A disabled user's leftover session must not bounce between /login and requireUser().
  if (session && !session.user.disabledAt) redirect(next);
  // The organization's OIDC-only choice, else OIDC_ONLY.
  const env = await organizationEnv(getDb(), getEnv());
  const t = await getTranslations("auth.login");
  const errorKey = typeof params.error === "string" ? (Object.hasOwn(ERRORS, params.error) ? ERRORS[params.error as keyof typeof ERRORS] : "other") : null;
  const error = errorKey ? t(`notices.${errorKey}`) : null;
  const notice = params.reset
    ? { tone: "success" as const, text: t("passwordUpdated") }
    : error
      ? { tone: "error" as const, text: error }
      : null;
  return (
    <div className="flex flex-col gap-4">
      {notice && (
        <Alert variant={notice.tone === "error" ? "destructive" : "success"} className="max-medium:mx-4 max-medium:w-auto">
          <AlertDescription>{notice.text}</AlertDescription>
        </Alert>
      )}
      <LoginForm
        providers={await visibleSocialProviders(getDb(), env)}
        sso={singleSignOn(env)}
        saml={!env.OIDC_ONLY && (await hasSamlProvider(getDb()))}
        emailSignIn={!env.OIDC_ONLY}
        // People of an organization that signed itself up (ADR-0024) start without a password.
        emailLinkFirst={(await currentHostedState(getDb(), requestTime())) !== null}
        next={next}
      />
    </div>
  );
}
