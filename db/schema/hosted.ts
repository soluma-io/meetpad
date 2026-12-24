import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { organization, tenantTable } from "./organization";

/**
 * Hosted self-serve (ADR-0024). An organization that signed itself up has one row here: its trial and
 * its Stripe subscription. An organization without a row (every self-hosted server, and those a
 * control plane makes) has no trial, is never billed, paused or deleted.
 */
export const hostedAccount = tenantTable(
  "hosted_account",
  {
    id: text("id").primaryKey(),
    /** The plan asked for at sign-up, and how it would be paid. */
    plan: text("plan").notNull(),
    interval: text("interval").notNull().default("monthly"),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Stripe's ids, and the subscription as last read from Stripe. */
    customerId: text("customer_id"),
    subscriptionId: text("subscription_id"),
    /** Stripe's word for it: active, trialing, past_due, unpaid, canceled, incomplete… */
    subscriptionStatus: text("subscription_status"),
    subscriptionItemId: text("subscription_item_id"),
    seats: integer("seats"),
    /**
     * What a seat of the subscription costs each `seat_interval`, in minor units of `seat_currency`, as
     * Stripe last said: the price it was bought at, whatever the server's billing settings say now.
     * Null where Stripe's price doesn't say what is paid (a discount, a tiered price).
     */
    seatAmount: integer("seat_amount"),
    seatCurrency: text("seat_currency"),
    seatInterval: text("seat_interval"),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    /** When a subscription stopped paying for the organization; the pause counts from then. */
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** The Checkout last opened, so only one is ever payable, and how many were opened (its idempotency key). */
    checkoutSessionId: text("checkout_session_id"),
    checkoutAttempt: integer("checkout_attempt").notNull().default(0),
    /** Lifecycle emails already queued (features/hosted/server/lifecycle.ts), and when the last notice went. */
    sentStages: text("sent_stages").array().notNull().default(sql`'{}'::text[]`),
    deletionNoticeAt: timestamp("deletion_notice_at", { withTimezone: true }),
    /** When the email that the booking pages are paused went; the time its data is kept counts from then. */
    pausedNoticeAt: timestamp("paused_notice_at", { withTimezone: true }),
    /** Checklist steps an administrator marked done on Home. */
    setupDone: text("setup_done").array().notNull().default(sql`'{}'::text[]`),
  },
  (t) => [
    uniqueIndex("hosted_account_organization_idx").on(t.organizationId),
    uniqueIndex("hosted_account_customer_idx").on(t.customerId),
    check("hosted_account_interval", sql`${t.interval} IN ('monthly', 'yearly')`),
    check("hosted_account_seat_interval", sql`${t.seatInterval} IN ('monthly', 'yearly')`),
  ],
);

/** The first time an organization took each step of the sign-up funnel. */
export const funnelEvent = tenantTable(
  "funnel_event",
  {
    id: text("id").primaryKey(),
    step: text("step").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("funnel_event_step_idx").on(t.organizationId, t.step)],
);

/**
 * Server-wide: someone part-way through signing up, before there is an organization. Row-level
 * security is on with no policy, so only the tables' owner reads or writes it: no organization's
 * request ever sees who is signing up. Pruned by the maintenance job.
 */
export const signup = pgTable(
  "signup",
  {
    id: text("id").primaryKey(),
    /** The browser's cookie, hashed. */
    tokenHash: text("token_hash").notNull(),
    email: text("email").notNull(),
    name: text("name").notNull().default(""),
    /** HMAC of the six-digit code; null once used or never sent. */
    codeHash: text("code_hash"),
    codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }),
    codeAttempts: integer("code_attempts").notNull().default(0),
    /** When the address was proven; only then may it create an organization. */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /** Google's or Microsoft's account, linked to the administrator's account when it is made. */
    provider: text("provider"),
    providerAccountId: text("provider_account_id"),
    plan: text("plan").notNull(),
    interval: text("interval").notNull(),
    locale: text("locale").notNull(),
    timeZone: text("time_zone"),
    /** The organization it became: a repeated submit goes on to it. */
    organizationId: text("organization_id").references(() => organization.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("signup_token_idx").on(t.tokenHash), index("signup_email_idx").on(t.email), index("signup_expires_idx").on(t.expiresAt)],
).enableRLS();

export type HostedAccountRow = typeof hostedAccount.$inferSelect;
export type SignupRow = typeof signup.$inferSelect;
