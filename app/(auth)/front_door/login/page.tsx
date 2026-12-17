import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { FindForm } from "@/features/signup/components/signup-forms";
import { frontDoorOf } from "@/lib/tenant/front-door";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("signup.login"))("title") };
}

/** /start/login on the sign-up host (ADR-0024): the way to the organization's own sign-in page. */
export default async function FindSignInPage({ searchParams }: PageProps<"/front_door/login">) {
  const config = frontDoorOf(await headers());
  if (!config) notFound();
  const { error } = await searchParams;
  const problem = error ? (await getTranslations("signup.errors"))("signIn") : null;
  return <FindForm baseDomain={config.baseDomain} problem={problem} />;
}
