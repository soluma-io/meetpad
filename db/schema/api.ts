import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { credential } from "./integrations";
import { tenantTable } from "./organization";

/**
 * Apps an admin installed and what they did (API-006, API-007), the meeting rooms made through
 * the API (INT-018) and idempotent replays (API-011). An app's secret is stored hashed and shown once.
 */

/**
 * An app an admin installed: it acts for people through the API with its scopes, never with
 * admin rights. Only the SHA-256 of its secret is stored; the secret is shown once.
 */
export const app = tenantTable("app", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** SHA-256 of the secret in `mp_app_<id>_<secret>` (`lc_app_` before 0.21). */
  secretHash: text("secret_hash").notNull(),
  scopes: text("scopes").array().notNull(),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  rotatedAt: timestamp("rotated_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

/** When an app last acted for a person; written at most once a minute. */
export const appUsage = tenantTable(
  "app_usage",
  {
    appId: text("app_id")
      .notNull()
      .references(() => app.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.appId, t.userId] })],
);

/** One row per write an app made for a person; pruned after 90 days. */
export const appRequest = tenantTable(
  "app_request",
  {
    id: text("id").primaryKey(),
    appId: text("app_id")
      .notNull()
      .references(() => app.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    path: text("path").notNull(),
    status: integer("status").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("app_request_app_at_idx").on(t.appId, t.at)],
);

/**
 * A room on the own meeting server (INT-016) that a person made through the API, not for a
 * booking (INT-018): an instant meeting, or one for an event in their own calendar.
 */
export const apiMeeting = tenantTable(
  "api_meeting",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The video service (INT-018): meeting_server, zoom or jitsi. */
    kind: text("kind").notNull().default("meeting_server"),
    /** A Zoom room's connection; gone (null) once the person disconnects Zoom. */
    credentialId: text("credential_id").references(() => credential.id, { onDelete: "set null" }),
    /** The service's room id (a Zoom meeting id, a Jitsi room name); also the id in API paths. */
    roomId: text("room_id").notNull(),
    url: text("url").notNull(),
    title: text("title").notNull(),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("api_meeting_room_idx").on(t.roomId), index("api_meeting_user_end_idx").on(t.userId, t.endAt).where(sql`${t.cancelledAt} IS NULL`)],
);

/**
 * One `Idempotency-Key` per person, route and key (API-011): a replay within 24 hours gets the
 * stored answer, a different body under the same key is refused. `status` is null while the first
 * request still runs (a short lease in `expires_at`).
 */
export const apiIdempotency = tenantTable(
  "api_idempotency",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The app that sent the request, when it came through one; part of the unique key. */
    appId: text("app_id").references(() => app.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    /** Method and concrete path, e.g. `POST /api/v1/bookings/<uid>/reschedule`. */
    route: text("route").notNull(),
    /** SHA-256 hex of the canonical JSON body. */
    requestHash: text("request_hash").notNull(),
    status: integer("status"),
    response: jsonb("response"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("api_idempotency_key_idx").on(t.userId, sql`coalesce(${t.appId}, '')`, t.route, t.key),
    index("api_idempotency_expires_idx").on(t.expiresAt),
    check("api_idempotency_key_length", sql`length(${t.key}) BETWEEN 1 AND 255`),
  ],
);
