import { z } from "zod";
import { API_SCOPES } from "@/lib/api/keys";

/** An app's name and scopes, as Administration > Integrations > Apps and `cli create-app` take them. */

export const APP_NAME_MAX = 60;

export const appNameSchema = z
  .string()
  .trim()
  .min(1, "App name is required")
  .max(APP_NAME_MAX, `At most ${APP_NAME_MAX} characters`)
  .refine((v) => !/[\u0000-\u001f\u007f-\u009f]/.test(v), "Use a single line");

export const appScopesSchema = z.array(z.enum(API_SCOPES)).min(1, "Pick at least one scope");

export const installAppSchema = z.object({ name: appNameSchema, scopes: appScopesSchema });
