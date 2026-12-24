import { sql } from "drizzle-orm";
import { check, index, jsonb, pgEnum, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { tenantTable } from "./organization";

/** AVL-009/010: out-of-office entries and public-holiday opt-in (ADR-0010). */
export const oooReason = pgEnum("ooo_reason", ["unspecified", "vacation", "travel", "sick", "public_holiday"]);

export const outOfOffice = tenantTable(
  "out_of_office",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    reason: oooReason("reason").notNull().default("unspecified"),
    /** Private to the person and whoever may manage their time off: never shown to bookers (nor is the reason). */
    notes: text("notes"),
    /** Forwarding: bookers are pointed to this person's page while the entry is active. */
    forwardToUserId: text("forward_to_user_id").references(() => user.id, { onDelete: "set null" }),
    /** A team admin may create an entry for a member; null = the user themself. */
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    index("out_of_office_user_start_idx").on(t.userId, t.startAt),
    check("out_of_office_order", sql`${t.endAt} > ${t.startAt}`),
    check("out_of_office_not_self", sql`${t.forwardToUserId} IS NULL OR ${t.forwardToUserId} <> ${t.userId}`),
  ],
);

/** One country per user; `disabledDates` are holidays the user still works (YYYY-MM-DD). */
export const holidaySetting = tenantTable("holiday_setting", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  countryCode: text("country_code").notNull(),
  disabledDates: jsonb("disabled_dates").$type<string[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export type OutOfOfficeRow = typeof outOfOffice.$inferSelect;
