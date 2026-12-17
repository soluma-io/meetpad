import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getOwnerDb } from "@/db/client";
import { organization } from "@/db/schema";
import { OpenForm, OrganizationForm } from "@/features/signup/components/signup-forms";
import { currentSignup } from "@/features/signup/server/begin";
import { frontDoorOf } from "@/lib/tenant/front-door";
import { FRONT_DOOR_PATH } from "@/lib/tenant/front-door-path";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("signup.organization"))("title") };
}

/** /start/organization on the sign-up host (ADR-0024): for whoever has proven their address there. */
export default async function SignupOrganizationPage() {
  const config = frontDoorOf(await headers());
  if (!config) notFound();
  const db = getOwnerDb();
  const row = await currentSignup(db, config);
  if (!row?.verifiedAt) redirect(FRONT_DOOR_PATH);
  if (row.organizationId) {
    const [made] = await db.select({ name: organization.name, slug: organization.slug }).from(organization).where(eq(organization.id, row.organizationId));
    if (made) return <OpenForm organization={made.name} host={`${made.slug}.${config.baseDomain}`} />;
  }
  return <OrganizationForm name={row.name} email={row.email} baseDomain={config.baseDomain} />;
}
