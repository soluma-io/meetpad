"use server";

import { revalidatePath } from "next/cache";
import type { ZodType } from "zod";
import { getDb } from "@/db/client";
import { requestAuditSource } from "@/features/audit/server/request";
import { type ActionState, fieldErrors } from "@/lib/actions";
import { requireAdminAction } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";
import { organizationOidcProvider } from "@/features/sso/server/oidc-provider";
import { logger } from "@/lib/logger";
import { checkAsset } from "../assets";
import { ASSET_KINDS, type AssetKind, refuseOidcOnly } from "../defaults";
import { accessSchema, brandingSchema, defaultsSchema, emailSchema, homePageSchema, securitySchema, themeSchema } from "../schemas";
import { deleteAsset, putAsset, type SettingsPatch, updateInstanceSettings } from "./service";

const FORBIDDEN: ActionState = { status: "error", message: "Only instance administrators can change these settings." };

/**
 * authenticate (admin) → validate → save → refresh every page, since branding is everywhere.
 * `refuse` checks what the schema can't know (the server's configuration): a field's error, or none.
 */
async function saveSection<T extends SettingsPatch>(
  schema: ZodType<T>,
  formData: FormData,
  section: string,
  refuse?: (value: T) => Record<string, string> | null | Promise<Record<string, string> | null>,
): Promise<ActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { status: "error", message: "Please fix the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const refused = await refuse?.(parsed.data);
  if (refused) return { status: "error", message: "Please fix the highlighted fields.", fieldErrors: refused };
  await updateInstanceSettings(getDb(), parsed.data, admin.id, { section, source: await requestAuditSource(admin) });
  logger.info("instance.settings_updated", { section, actorId: admin.id });
  revalidatePath("/", "layout");
  return { status: "success", message: "Settings saved." };
}

export async function saveBrandingAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return saveSection(brandingSchema, formData, "branding");
}

export async function saveThemeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return saveSection(themeSchema, formData, "theme");
}

export async function saveEmailAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return saveSection(emailSchema, formData, "email");
}

/** The home page text and the sign-in notice (Branding, General tab). */
export async function saveHomePageAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return saveSection(homePageSchema, formData, "home_page");
}

/**
 * Who may make an account, the sign-in buttons, the booking check, sign-in through the identity
 * provider only and the embed allow-list (Settings > Access). OIDC-only needs the server's
 * identity provider: without it nobody could sign in.
 */
export async function saveAccessAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return saveSection(accessSchema, formData, "access", async (value) => {
    if (value.oidcOnly === undefined || value.oidcOnly === null) return null;
    const refused = refuseOidcOnly(value.oidcOnly, await organizationOidcProvider(getDb(), getEnv()));
    if (refused === "no_provider") return { oidcOnly: "This server has no identity provider to sign in through." };
    if (refused === "locked") return { oidcOnly: "Set for this server by its operator." };
    return null;
  });
}

/** What a new account starts with (Settings > General). */
export async function saveDefaultsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return saveSection(defaultsSchema, formData, "defaults");
}

/** Whether every member must set up two-factor sign-in (Settings > Access). */
export async function saveSecurityAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return saveSection(securitySchema, formData, "security");
}

function assetKind(value: FormDataEntryValue | null): AssetKind | null {
  return ASSET_KINDS.find((k) => k === value) ?? null;
}

export async function uploadAssetAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const kind = assetKind(formData.get("kind"));
  const file = formData.get("file");
  if (!kind || !(file instanceof File)) return { status: "error", message: "Choose a file to upload." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const check = checkAsset(kind, bytes);
  if (!check.ok) return { status: "error", message: check.message, fieldErrors: { [kind]: check.message } };
  await putAsset(getDb(), kind, bytes, check.mimeType, await requestAuditSource(admin));
  logger.info("instance.asset_uploaded", { kind, mimeType: check.mimeType, size: bytes.byteLength, actorId: admin.id });
  revalidatePath("/", "layout");
  return { status: "success", message: "Image uploaded." };
}

export async function resetAssetAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const kind = assetKind(formData.get("kind"));
  if (!kind) return { status: "error", message: "Unknown image." };
  await deleteAsset(getDb(), kind, await requestAuditSource(admin));
  logger.info("instance.asset_removed", { kind, actorId: admin.id });
  revalidatePath("/", "layout");
  return { status: "success", message: "Restored the default image." };
}
