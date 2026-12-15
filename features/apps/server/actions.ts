"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db/client";
import { requestAuditSource } from "@/features/audit/server/request";
import { fieldErrors } from "@/lib/actions";
import { requireAdminAction } from "@/lib/auth/session";
import { requestTime } from "@/lib/clock";
import { logger } from "@/lib/logger";
import { appNameSchema, appScopesSchema, installAppSchema } from "../schemas";
import { type AppActionState, installApp, revokeApp, rotateAppSecret, updateApp } from "./service";

/** Administration > Integrations > Apps: install, rename or change the scopes, rotate the secret, revoke. Admins only. */

const FORBIDDEN: AppActionState = { status: "error", message: "Only instance administrators can change these settings." };
const INVALID: AppActionState = { status: "error", message: "Invalid request." };

const appInput = z.object({ appId: z.string().min(1).max(64) });
/** The app page saves one field at a time: the name, or the scopes (at least one). */
const updateInput = appInput.extend({ name: appNameSchema.optional(), scopes: appScopesSchema.optional() });

const refresh = () => revalidatePath("/settings/integrations", "layout");

export async function installAppAction(_prev: AppActionState, formData: FormData): Promise<AppActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const parsed = installAppSchema.safeParse({ name: formData.get("name") ?? "", scopes: formData.getAll("scopes") });
  if (!parsed.success) return { status: "error", message: "Please fix the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  const made = await installApp(getDb(), { ...parsed.data, createdBy: admin.id, now: requestTime(), source: await requestAuditSource(admin) });
  logger.info("apps.installed", { appId: made.app.id, actorId: admin.id, scopes: made.app.scopes });
  refresh();
  return { status: "success", appId: made.app.id, secret: made.secret };
}

/** Saves the name or the scopes from the app's page; a revoked app cannot change. */
export async function updateAppAction(_prev: AppActionState, formData: FormData): Promise<AppActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const parsed = updateInput.safeParse({
    appId: formData.get("appId"),
    name: formData.get("name") ?? undefined,
    scopes: formData.has("scopes") ? formData.getAll("scopes") : undefined,
  });
  if (!parsed.success) return { status: "error", message: "Please fix the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  const { appId, name, scopes } = parsed.data;
  if (name === undefined && scopes === undefined) return INVALID;
  const changed = await updateApp(getDb(), appId, { name, scopes }, await requestAuditSource(admin));
  if (!changed) return INVALID;
  if (changed.length) {
    logger.info("apps.updated", { appId, actorId: admin.id, keys: changed });
    refresh();
  }
  return { status: "success", appId };
}

export async function rotateAppSecretAction(_prev: AppActionState, formData: FormData): Promise<AppActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const parsed = appInput.safeParse({ appId: formData.get("appId") });
  if (!parsed.success) return INVALID;
  const secret = await rotateAppSecret(getDb(), parsed.data.appId, requestTime(), await requestAuditSource(admin));
  if (!secret) return INVALID;
  logger.info("apps.rotated", { appId: parsed.data.appId, actorId: admin.id });
  refresh();
  return { status: "success", appId: parsed.data.appId, secret };
}

export async function revokeAppAction(_prev: AppActionState, formData: FormData): Promise<AppActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const parsed = appInput.safeParse({ appId: formData.get("appId") });
  if (!parsed.success) return INVALID;
  if (!(await revokeApp(getDb(), parsed.data.appId, requestTime(), await requestAuditSource(admin)))) return INVALID;
  logger.info("apps.revoked", { appId: parsed.data.appId, actorId: admin.id });
  refresh();
  return { status: "success", appId: parsed.data.appId };
}
