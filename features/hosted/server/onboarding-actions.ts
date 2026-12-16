"use server";

import { eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { organization } from "@/db/schema";
import { invitePeople } from "@/features/admin-users/server/invite-people";
import { inviteUsersSchema } from "@/features/admin-users/schemas";
import { invalidatePublicContext } from "@/features/bookings/server/public-context";
import { listConnections } from "@/features/calendars/server/connections";
import { type ActionState, fieldErrors } from "@/lib/actions";
import { requireAdminAction, type SessionUser } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";
import type { HostedAccountRow } from "@/db/schema";
import { firstLocation, ORGANIZATION_STEPS, TEMPLATES, welcomeHref } from "../onboarding";
import { loadHostedAccount } from "./account";
import { applyTemplate, claimUsername, recordSetupStep } from "./onboarding";

const FORBIDDEN: ActionState = { status: "error", message: "Only admins can do this." };
const FIX: ActionState = { status: "error", message: "Please fix the highlighted fields." };

/** An administrator of an organization that signed itself up, or null for everyone else. */
async function owner(): Promise<{ admin: SessionUser; account: HostedAccountRow } | null> {
  const admin = await requireAdminAction();
  const account = admin && (await loadHostedAccount(getDb()));
  return admin && account ? { admin, account } : null;
}

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
};

/** Step 2: the first event type from a template, and the address of the person's booking page. */
export async function chooseTemplateAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const who = await owner();
  if (!who) return FORBIDDEN;
  const { admin, account } = who;
  const template = TEMPLATES.find((t) => t.id === text(form, "template"));
  if (!template) return { ...FIX, fieldErrors: { template: "Pick one to start with" } };
  const db = getDb();
  if (!admin.username) {
    const problem = await claimUsername(db, admin.id, text(form, "username").slice(0, 100));
    if (problem) return { ...FIX, fieldErrors: { username: problem } };
  }
  const env = getEnv();
  const [t, connections, [named]] = await Promise.all([
    getTranslations("welcome.templates"),
    listConnections(db, admin.id, env),
    db.select({ name: organization.name, slug: organization.slug }).from(organization).where(eq(organization.id, account.organizationId)),
  ]);
  const working = connections.filter((c) => !c.invalid).map((c) => c.provider);
  await applyTemplate(db, admin, {
    template: template.id,
    title: t(`${template.id}.title`),
    organization: named,
    locations: firstLocation(working, Boolean(env.meetingServer)),
  });
  await recordSetupStep(db, account.organizationId, "eventType");
  invalidatePublicContext();
  redirect(welcomeHref("invite"));
}

/** Step 3: invitations like the ones from Settings > Users, everyone as a member. */
export async function inviteTeammatesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const who = await owner();
  if (!who) return FORBIDDEN;
  const parsed = inviteUsersSchema.safeParse({ emails: text(form, "emails"), role: "user" });
  if (!parsed.success) return { ...FIX, fieldErrors: fieldErrors(parsed.error) };
  const refused = await invitePeople(who.admin, parsed.data);
  if (refused) return refused;
  redirect("/home");
}

/** Home's checklist: "Done" on a step of the organization's. */
export async function markSetupDoneAction(step: string): Promise<void> {
  const who = await owner();
  const known = ORGANIZATION_STEPS.find((s) => s === step);
  if (!who || !known) return;
  await recordSetupStep(getDb(), who.account.organizationId, known);
  revalidatePath("/home");
}
