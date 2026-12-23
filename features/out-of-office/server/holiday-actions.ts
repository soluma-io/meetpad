"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { parseDate } from "@/lib/availability/tz";
import { HOLIDAY_COUNTRIES, saveHolidaySetting } from "./holidays";

export type HolidayActionState = {
  status: "idle" | "success" | "error";
  message?: string;
};

const isoDate = z.string().refine((d) => {
  try {
    parseDate(d);
    return true;
  } catch {
    return false;
  }
}, "Use YYYY-MM-DD");

const countries = new Set(HOLIDAY_COUNTRIES.map((c) => c.code));

const holidayFormSchema = z.object({
  /** Empty means "off". */
  countryCode: z
    .string()
    .trim()
    .transform((c) => (c === "" ? null : c.toUpperCase()))
    .refine((c) => c === null || countries.has(c), "Unknown country"),
  disabledDates: z.array(isoDate).max(400),
});

export async function saveHolidaysAction(_prev: HolidayActionState, formData: FormData): Promise<HolidayActionState> {
  // 1. authenticate  2. validate  3. act on the session user only (never an id from input)
  const user = await requireUser();
  const parsed = holidayFormSchema.safeParse({
    countryCode: formData.get("countryCode") ?? "",
    disabledDates: formData.getAll("disabledDates").map(String),
  });
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message ?? "Invalid holiday settings." };
  await saveHolidaySetting(getDb(), user.id, parsed.data);
  revalidatePath("/availability/time-off");
  return { status: "success", message: "Holidays saved." };
}
