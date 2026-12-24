"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import { type ActionState, fieldErrors } from "@/lib/actions";
import { requireUser } from "@/lib/auth/session";
import { isValidTimeZone } from "@/lib/availability/tz";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { enqueue } from "@/lib/jobs/enqueue";
import { MAX_WINDOW_DAYS } from "@/features/api/server/slots";
import { hostCreateBooking, hostSlots } from "./host-booking";

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

const schema = z.object({
  eventTypeId: z.string().min(1).max(64),
  start: z.number().int().positive(),
  durationMin: z.number().int().positive(),
  attendee: z.object({
    name: z.string().trim().min(1).max(100),
    email,
    timeZone: z.string().refine(isValidTimeZone, "Unknown time zone"),
    locale: z.string().max(35).default("en"),
    firstName: z.string().trim().min(1).max(60).optional(),
    lastName: z.string().trim().min(1).max(60).optional(),
  }),
  guests: z.array(email).max(10).default([]),
  notes: z.string().max(2000).optional(),
  locationIndex: z.number().int().min(0).max(10).optional(),
  phone: z
    .string()
    .trim()
    .transform((v) => v.replace(/[\s()-]/g, ""))
    .pipe(z.string().regex(/^\+[1-9]\d{6,14}$/, "Enter the number in international format, e.g. +14155550100"))
    .optional(),
  responses: z.record(z.string().max(40), z.unknown()).default({}),
  anyTime: z.boolean().default(false),
  idempotencyKey: z.string().min(16).max(64).optional(),
});

/** A host books a meeting for an attendee (BKG-017), outside their availability when `anyTime`. */
export async function hostCreateBookingAction(payload: unknown): Promise<ActionState & { uid?: string; href?: string }> {
  const user = await requireUser();
  const parsed = schema.safeParse(payload);
  if (!parsed.success) return { status: "error", message: "Please check the form.", fieldErrors: fieldErrors(parsed.error) };
  const result = await hostCreateBooking(getDb(), user, parsed.data, { cipher: cipherFromEnv(getEnv()), enqueue, now: Date.now() });
  return result.ok ? { status: "success", uid: result.uid, href: result.href } : { status: "error", message: result.message, fieldErrors: result.fieldErrors };
}

const slotsInput = z
  .object({
    eventTypeId: z.string().min(1).max(64),
    durationMin: z.number().int().positive(),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  })
  .refine((q) => q.end > q.start && q.end - q.start <= MAX_WINDOW_DAYS * 86_400_000);

export type HostSlots = { ok: true; slots: { start: number; end: number; seats?: number }[] } | { ok: false; message: string };

/**
 * The free times of an event type the signed-in person may book for someone ("+ Booking"): the same check
 * and the same slots as the API's `GET /slots`. Anything else is "No such event type of yours.".
 */
export async function hostSlotsAction(payload: unknown): Promise<HostSlots> {
  const user = await requireUser({ access: "read" });
  const parsed = slotsInput.safeParse(payload);
  if (!parsed.success) return { ok: false, message: "Please check the form." };
  return hostSlots(getDb(), user, parsed.data, Date.now());
}
