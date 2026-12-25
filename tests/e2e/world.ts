import { randomUUID } from "node:crypto";
import { type Browser, type BrowserContextOptions, expect } from "@playwright/test";
import { Pool } from "pg";
import { signUpVerified, waitForHydration } from "./helpers";

/**
 * A filled organization for the screens that look at every page: one admin, one manager and one
 * member sign up; the rest (teams, bookings, webhooks, apps, schedules, forms, attributes) is
 * written straight to the database, so every page shows real rows. Used by the design compare
 * screenshots (screens.spec.ts) and the layout check (layout-rules.spec.ts).
 */

export const TZ = "Europe/Berlin";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * About two days before `now`, at the widest a date and time is written in TZ ("Dec 13, 2026,
 * 22:45", "10:45 PM" on a 12-hour clock): a two-digit day and hour. A table that cuts a time then
 * fails the layout check on every day, not only from the 10th of the month on (issue #56).
 */
function widestRecent(now: number) {
  const at = new Date(now - 2 * DAY);
  if (at.getUTCDate() < 10) at.setTime(at.getTime() - 10 * DAY);
  // 21:45 UTC is 22:45 in Berlin in winter and 23:45 in summer: the same day, never past midnight.
  at.setUTCHours(21, 45, 0, 0);
  return at;
}

export type Persona = "admin" | "manager" | "member" | "booker";
export type World = {
  state: Record<Persona, BrowserContextOptions["storageState"]>;
  usernames: Record<"manager" | "member", string>;
  teamSlug: string;
  intro: string;
  ids: Record<Exclude<Persona, "booker">, string>;
  team: string;
  otherTeam: string;
  teamType: string;
  /** The team's managed event type, the manager's copy of it, and the member's own event type. */
  managedType: string;
  managedCopy: string;
  memberType: string;
  form: string;
  teamSchedule: string;
  attribute: string;
  app: string;
  joinPath: string;
  /** The manager's own routing form, the organization-wide webhook and the member's default schedule. */
  personalForm: string;
  webhook: string;
  memberSchedule: string;
  /** The manager's booking whose payment waits for a check (Settings > Payments, To review). */
  paymentToReview: string;
};
let pool: Pool | undefined;
export async function sql<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  pool ??= new Pool({ connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL, max: 2 });
  return (await pool.query(text, values)).rows as T[];
}
/** Closes the seed's database pool; call it from the spec's afterAll. */
export async function closeWorldPool() {
  await pool?.end();
  pool = undefined;
}

const id = () => randomUUID();
/** A column that exists before the organization model's clean-up and not after it. */
const hasColumn = async (table: string, column: string) =>
  (await sql(`SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`, [table, column])).length > 0;

/** A readable value, unless an earlier run on this database took it. */
async function free(table: string, column: string, wanted: string, tag: string) {
  const taken = await sql(`SELECT 1 FROM "${table}" WHERE "${column}" = $1`, [wanted]);
  return taken.length ? wanted.replace(/^([^@]+)/, `$1-${tag}`) : wanted;
}

/** Signs a person up, gives them a readable email, username, time zone and role; returns their id and session. */
async function person(browser: Browser, name: string, local: string, role: "admin" | "user", tag: string) {
  const context = await browser.newContext({ timezoneId: TZ, locale: "en-US" });
  const page = await context.newPage();
  const signedUp = await signUpVerified(page, name, local);
  const email = await free("user", "email", `${local}@example.com`, tag);
  const username = await free("user", "username", local, tag);
  await sql(`UPDATE "user" SET email = $1, username = $2, time_zone = $3, role = $4 WHERE email = $5`, [email, username, TZ, role, signedUp]);
  const [row] = await sql<{ id: string }>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  const state = await context.storageState();
  await context.close();
  return { id: row.id, email, username, state };
}

/** A profile picture, as an address the content policy allows: a small portrait, so it reads as a photo, not as the empty avatar. */
const PICTURE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%239fb8c8'/%3E%3Cpath d='M10 64c1-12 10-18 22-18s21 6 22 18z' fill='%232f4858'/%3E%3Cpath d='M27 40h10v9a5 5 0 0 1-10 0z' fill='%23c98f6d'/%3E%3Cellipse cx='32' cy='29' rx='11' ry='13' fill='%23dba37f'/%3E%3Cpath d='M20 28c-1-11 6-17 13-17s13 5 12 16c-2-5-6-8-12-8-5 0-9 2-13 9z' fill='%232b2118'/%3E%3Ccircle cx='27.5' cy='30' r='1.3' fill='%232b2118'/%3E%3Ccircle cx='36.5' cy='30' r='1.3' fill='%232b2118'/%3E%3Cpath d='M28.5 36.5q3.5 2.5 7 0' stroke='%238a4b37' stroke-width='1.3' fill='none' stroke-linecap='round'/%3E%3C/svg%3E";

/** People who never sign in: team members to fill the tables. */
async function quietPerson(name: string, local: string, tag: string, image: string | null = null) {
  const userId = id();
  const email = await free("user", "email", `${local}@example.com`, tag);
  await sql(`INSERT INTO "user" (id, name, email, email_verified, time_zone, image) VALUES ($1, $2, $3, true, $4, $5)`, [userId, name, email, TZ, image]);
  return userId;
}

/** The world's people by the local part of their address, and its teams by slug: a later run may have added "-<tag>". */
const WORLD_PEOPLE = ["dana", "luis", "ana", "sam", "ines", "tom"];
const WORLD_TEAMS = ["customer-success", "sales"];
const tagged = (names: readonly string[], suffix = "") => `^(${names.join("|")})(-[0-9a-z]+)?${suffix}$`;

/**
 * Takes away a world an earlier run left on this database, so a run leaves one world, not a second beside the first
 * (the contact sheets showed two "Helpdesk sync" and two of each person). Its people take their event types, bookings,
 * schedules, forms and webhooks with them; payments outlive a booking and apps outlive their maker, so those go first.
 * Nobody else's rows match: other specs sign people up as <prefix>-<time>-<random>@example.com.
 */
async function removeEarlierWorld() {
  const people = (await sql<{ id: string }>(`SELECT id FROM "user" WHERE email ~ $1`, [tagged(WORLD_PEOPLE, "@example\\.com")])).map((r) => r.id);
  await sql(`DELETE FROM team WHERE slug ~ $1`, [tagged(WORLD_TEAMS)]);
  if (people.length === 0) return;
  await sql(`DELETE FROM payment WHERE booking_id IN (SELECT id FROM booking WHERE organizer_id = ANY($1))`, [people]);
  await sql(`DELETE FROM app WHERE created_by = ANY($1)`, [people]);
  await sql(`DELETE FROM "user" WHERE id = ANY($1)`, [people]);
}

export async function seed(browser: Browser): Promise<World> {
  await removeEarlierWorld();
  const tag = Date.now().toString(36);
  const admin = await person(browser, "Dana Ortiz", "dana", "admin", tag);
  const manager = await person(browser, "Luis Vega", "luis", "user", tag);
  const member = await person(browser, "Ana Ruiz", "ana", "user", tag);
  const sam = await quietPerson("Sam Lee", "sam", tag, PICTURE);
  const ines = await quietPerson("Ines Mora", "ines", tag);
  const tom = await quietPerson("Tom Ford", "tom", tag);

  // Two teams; the admin is in neither (an admin runs a team without joining it).
  const team = id();
  const otherTeam = id();
  const teamSlug = await free("team", "slug", "customer-success", tag);
  await sql(`INSERT INTO team (id, name, slug, booking_limits) VALUES ($1, 'Customer Success', $2, '{"day":4,"week":15}'), ($3, 'Sales', $4, '{}')`, [
    team,
    teamSlug,
    otherTeam,
    await free("team", "slug", "sales", tag),
  ]);
  const withRole = await hasColumn("membership", "role");
  const join = async (teamId: string, userId: string, isManager: boolean) =>
    withRole
      ? sql(`INSERT INTO membership (team_id, user_id, is_manager, role) VALUES ($1, $2, $3, 'member')`, [teamId, userId, isManager])
      : sql(`INSERT INTO membership (team_id, user_id, is_manager) VALUES ($1, $2, $3)`, [teamId, userId, isManager]);
  await join(team, manager.id, true);
  await join(team, member.id, false);
  await join(team, sam, false);
  await join(team, ines, false);
  await join(otherTeam, ines, true);
  await join(otherTeam, tom, false);

  // An email invitation to Sales for the member: the card on their Home.
  const invitationRole = await hasColumn("team_invitation", "role");
  await sql(
    `INSERT INTO team_invitation (id, team_id, email, invited_by, expires_at${invitationRole ? ", role" : ""}) VALUES ($1, $2, $3, $4, now() + interval '14 days'${invitationRole ? ", 'member'" : ""})`,
    [id(), otherTeam, member.email, admin.id],
  );

  // Event types: the manager's own, and two of the team's with the manager and the member as hosts.
  const intro = id();
  const consult = id();
  const teamType = id();
  const demo = id();
  await sql(
    `INSERT INTO event_type (id, owner_user_id, title, slug, duration_minutes, description, requires_confirmation) VALUES
      ($1, $3, 'Intro call', 'intro', 15, 'A quick hello to see whether we are a good fit.', false),
      ($2, $3, 'Consultation', 'consultation', 60, 'A deep dive into your workflow.', true)`,
    [intro, consult, manager.id],
  );
  await sql(
    `INSERT INTO event_type (id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes, description, requires_confirmation) VALUES
      ($1, $3, $4, 'round_robin', 'Onboarding', 'onboarding', 45, 'Set up your account with one of us.', true),
      ($2, $3, $4, 'collective', 'Quarterly review', 'quarterly-review', 60, null, false)`,
    [teamType, demo, admin.id, team],
  );
  await sql(`INSERT INTO event_type_host (event_type_id, user_id) VALUES ($1, $3), ($1, $4), ($2, $3), ($2, $4), ($2, $5)`, [
    teamType,
    demo,
    manager.id,
    member.id,
    sam,
  ]);

  // A managed team event type, and the manager's own copy of it (its bookings carry the team's badge). The template
  // locks its durations and its timing, so the copy's Basics and Limits show settings that are off.
  const managed = id();
  const managedCopy = id();
  await sql(
    `INSERT INTO event_type (id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes, description, locked_fields) VALUES
      ($1, $2, $3, 'managed', 'Product demo', 'product-demo', 30, 'A walk through the product.', '["durations","timing"]')`,
    [managed, admin.id, team],
  );
  await sql(
    `INSERT INTO event_type (id, owner_user_id, parent_id, title, slug, duration_minutes, description) VALUES
      ($1, $2, $3, 'Product demo', 'product-demo', 30, 'A walk through the product.')`,
    [managedCopy, manager.id, managed],
  );
  // The manager is assigned to the template: their copy above is what that assignment made.
  await sql(`INSERT INTO event_type_host (event_type_id, user_id) VALUES ($1, $2)`, [managed, manager.id]);
  const memberType = id();
  await sql(
    `INSERT INTO event_type (id, owner_user_id, title, slug, duration_minutes, description) VALUES
      ($1, $2, 'Coffee chat', 'coffee', 30, 'Half an hour to get to know each other.')`,
    [memberType, member.id],
  );

  // The manager's bookings: upcoming, one awaiting confirmation, past and cancelled.
  const now = Date.now();
  const at = (days: number, hour: number) => {
    const d = new Date(now + days * DAY);
    d.setUTCHours(hour - 1, 0, 0, 0); // Berlin is UTC+1 in winter
    return d;
  };
  type B = { type: string; title: string; who: string; start: Date; minutes: number; status: string; host: string };
  const bookings: B[] = [
    { type: intro, title: "Intro call", who: "Maya Chen", start: at(1, 10), minutes: 15, status: "accepted", host: manager.id },
    { type: teamType, title: "Onboarding", who: "Jonas Weber", start: at(1, 14), minutes: 45, status: "pending", host: manager.id },
    { type: consult, title: "Consultation", who: "Priya Nair", start: at(2, 9), minutes: 60, status: "accepted", host: manager.id },
    { type: teamType, title: "Onboarding", who: "Selin Aydin", start: at(3, 11), minutes: 45, status: "accepted", host: manager.id },
    { type: managedCopy, title: "Product demo", who: "Ravi Shah", start: at(3, 15), minutes: 30, status: "accepted", host: manager.id },
    { type: intro, title: "Intro call", who: "Noah Kim", start: at(4, 15), minutes: 15, status: "accepted", host: manager.id },
    { type: teamType, title: "Onboarding", who: "Lena Fischer", start: at(2, 16), minutes: 45, status: "accepted", host: member.id },
    { type: intro, title: "Intro call", who: "Ella Park", start: at(-2, 10), minutes: 15, status: "accepted", host: manager.id },
    { type: consult, title: "Consultation", who: "Omar Haddad", start: at(-5, 13), minutes: 60, status: "accepted", host: manager.id },
    { type: intro, title: "Intro call", who: "Zoe Martin", start: at(5, 9), minutes: 15, status: "cancelled", host: manager.id },
  ];
  let paymentToReview = "";
  for (const b of bookings) {
    const bookingId = id();
    const uid = id();
    const end = new Date(b.start.getTime() + b.minutes * 60_000);
    await sql(
      `INSERT INTO booking (id, uid, manage_token_hash, ical_uid, event_type_id, organizer_id, status, title, start_at, end_at, time_zone, location_kind, cancelled_at, cancelled_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'jitsi', $12, $13)`,
      [bookingId, uid, id(), `${id()}@meetpad`, b.type, b.host, b.status, `${b.title} with ${b.who}`, b.start, end, TZ,
        b.status === "cancelled" ? new Date(now - DAY) : null, b.status === "cancelled" ? "attendee" : null],
    );
    // Lena Fischer booked in German: the mails about her booking are hers in German.
    await sql(`INSERT INTO attendee (id, booking_id, name, email, time_zone, locale) VALUES ($1, $2, $3, $4, $5, $6)`, [
      id(), bookingId, b.who, `${b.who.toLowerCase().replace(/\W+/g, ".")}@example.com`, TZ, b.who === "Lena Fischer" ? "de-DE" : "en",
    ]);
    await sql(`INSERT INTO booking_host (booking_id, user_id, blocked_start, blocked_end, active) VALUES ($1, $2, $3, $4, $5)`, [
      bookingId, b.host, b.start, end, b.status !== "cancelled",
    ]);
    // One consultation was paid at another amount than its price: it waits for a check (PAY-003).
    if (b.who === "Priya Nair") {
      paymentToReview = uid;
      await sql(
        `INSERT INTO payment (id, booking_id, provider, external_id, external_payment_id, amount, currency, status, hold_until, paid_at, expected_amount, expected_currency)
         VALUES ($1, $2, 'stripe', $3, $4, 4500, 'EUR', 'paid', now(), now(), 5000, 'EUR')`,
        [id(), bookingId, `cs_test_${id().slice(0, 8)}`, `pi_test_${id().slice(0, 8)}`],
      );
    }
  }

  // A team schedule.
  const teamSchedule = id();
  await sql(`INSERT INTO schedule (id, team_id, name, time_zone) VALUES ($1, $2, 'Support rota', $3)`, [teamSchedule, team, TZ]);
  for (const weekday of [1, 2, 3, 4, 5]) {
    await sql(`INSERT INTO schedule_rule (id, schedule_id, weekday, start_time, end_time) VALUES ($1, $2, $3, '08:00', $4)`, [
      id(), teamSchedule, weekday, weekday === 5 ? "14:00" : "18:00",
    ]);
  }

  // The member's working hours (the default schedule Availability would make on a first visit).
  const memberSchedule = id();
  await sql(`INSERT INTO schedule (id, user_id, name, time_zone, is_default) VALUES ($1, $2, 'Working hours', $3, true)`, [memberSchedule, member.id, TZ]);
  for (const weekday of [1, 2, 3, 4, 5]) {
    await sql(`INSERT INTO schedule_rule (id, schedule_id, weekday, start_time, end_time) VALUES ($1, $2, $3, '09:00', '17:00')`, [id(), memberSchedule, weekday]);
  }
  // The manager's working hours, so the editor's preview and their booking pages show times.
  const managerSchedule = id();
  await sql(`INSERT INTO schedule (id, user_id, name, time_zone, is_default) VALUES ($1, $2, 'Working hours', $3, true)`, [managerSchedule, manager.id, TZ]);
  for (const weekday of [1, 2, 3, 4, 5]) {
    await sql(`INSERT INTO schedule_rule (id, schedule_id, weekday, start_time, end_time) VALUES ($1, $2, $3, '09:00', '17:00')`, [id(), managerSchedule, weekday]);
  }

  // Attributes with options, and the members' values.
  const attribute = id();
  const languages = id();
  const level = id();
  await sql(`INSERT INTO attribute (id, team_id, name, slug, type, position) VALUES
    ($1, $4, 'Region', 'region', 'single_select', 0), ($2, $4, 'Languages', 'languages', 'multi_select', 1), ($3, $4, 'Seniority', 'seniority', 'number', 2)`,
  [attribute, languages, level, team]);
  const options: Record<string, string> = {};
  for (const [attr, values] of [[attribute, ["Americas", "Europe", "Asia Pacific"]], [languages, ["English", "German", "Spanish"]]] as const) {
    for (const [position, value] of values.entries()) {
      options[value] = id();
      await sql(`INSERT INTO attribute_option (id, attribute_id, value, position) VALUES ($1, $2, $3, $4)`, [options[value], attr, value, position]);
    }
  }
  const value = (userId: string, attr: string, option: string | null, text: string | null = null) =>
    sql(`INSERT INTO member_attribute (id, team_id, user_id, attribute_id, option_id, value) VALUES ($1, $2, $3, $4, $5, $6)`, [
      id(), team, userId, attr, option, text,
    ]);
  await value(manager.id, attribute, options.Europe);
  await value(manager.id, languages, options.English);
  await value(manager.id, languages, options.Spanish);
  await value(manager.id, level, null, "3");
  await value(member.id, attribute, options.Americas);
  await value(member.id, languages, options.English);
  await value(sam, attribute, options["Asia Pacific"]);

  // A team routing form, and a personal one for the manager.
  const form = id();
  const fields = JSON.stringify([
    { key: "need", label: "What do you need?", type: "radio", required: true, options: ["Setup", "Billing", "Other"] },
    { key: "size", label: "Team size", type: "number", required: true, options: [] },
    { key: "notes", label: "Anything else?", type: "text", required: false, options: [] },
  ]);
  const rules = JSON.stringify([
    { id: "r1", match: "all", conditions: [{ field: "need", operator: "equals", value: ["Setup"] }], action: { kind: "event_type", eventTypeId: teamType } },
    { id: "r2", match: "any", conditions: [{ field: "need", operator: "in", value: ["Billing", "Other"] }], action: { kind: "message", message: "Thanks, we will write to you within a day." } },
  ]);
  const fallback = JSON.stringify({ kind: "external_url", url: "https://example.com/contact" });
  await sql(`INSERT INTO routing_form (id, owner_user_id, team_id, name, description, fields, rules, fallback) VALUES ($1, $2, $3, 'Support intake', 'Sends new customers to the right call.', $4, $5, $6)`, [
    form, manager.id, team, fields, rules, fallback,
  ]);
  const personalForm = id();
  await sql(`INSERT INTO routing_form (id, owner_user_id, name, fields, rules, fallback) VALUES ($1, $2, 'Project intake', $3, '[]', $4)`, [
    personalForm, manager.id, fields, fallback,
  ]);
  for (const [hours, need, ruleId] of [[2, "Setup", "r1"], [7, "Billing", "r2"], [26, "Other", "r2"]] as const) {
    await sql(`INSERT INTO routing_form_response (id, form_id, answers, trace, matched_rule_id, action, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
      id(), form, JSON.stringify({ need, size: 4, notes: "" }), JSON.stringify([{ ruleId, matched: true }]), ruleId,
      JSON.stringify(ruleId === "r1" ? { kind: "event_type", eventTypeId: teamType } : { kind: "message", message: "Thanks" }), new Date(now - hours * HOUR),
    ]);
  }

  // Webhooks of each scope, with a delivery log on the organization-wide one. Nothing is sent:
  // the secret is a placeholder and no booking is made through the app.
  const orgHook = id();
  await sql(`INSERT INTO webhook (id, owner_user_id, instance_wide, url, encrypted_secret, triggers) VALUES ($1, $2, true, 'https://crm.example.com/hooks/meetpad', 'placeholder', '{BOOKING_CREATED,BOOKING_CANCELLED,BOOKING_RESCHEDULED}')`, [orgHook, admin.id]);
  await sql(`INSERT INTO webhook (id, owner_user_id, team_id, url, encrypted_secret, triggers) VALUES ($1, $2, $3, 'https://support.example.com/intake', 'placeholder', '{BOOKING_CREATED}')`, [id(), admin.id, team]);
  await sql(`INSERT INTO webhook (id, owner_user_id, url, encrypted_secret, triggers, active) VALUES ($1, $2, 'https://hooks.example.org/ana', 'placeholder', '{BOOKING_CREATED,BOOKING_CANCELLED}', false)`, [id(), member.id]);
  await sql(`INSERT INTO webhook (id, owner_user_id, event_type_id, url, encrypted_secret, triggers) VALUES ($1, $2, $3, 'https://sheets.example.net/intro', 'placeholder', '{BOOKING_CREATED}')`, [id(), admin.id, intro]);
  await sql(`INSERT INTO webhook_delivery (id, webhook_id, trigger, payload, status, attempts, response_status, latency_ms, created_at) VALUES
    ($1, $3, 'BOOKING_CREATED', '{}', 'success', 1, 200, 180, $4), ($2, $3, 'BOOKING_CANCELLED', '{}', 'failed', 3, 500, 2100, $5)`,
  [id(), id(), orgHook, new Date(now - HOUR), new Date(now - 3 * HOUR)]);

  // Two installed apps with use and writes.
  const app = id();
  await sql(`INSERT INTO app (id, name, secret_hash, scopes, created_by, created_at) VALUES
    ($1, 'Helpdesk sync', $3, '{bookings:read,bookings:write,event_types:read}', $5, $6), ($2, 'Reporting', $4, '{bookings:read}', $5, $7)`,
  [app, id(), id(), id(), admin.id, new Date(now - 20 * DAY), new Date(now - 3 * DAY)]);
  await sql(`INSERT INTO app_usage (app_id, user_id, last_used_at) VALUES ($1, $2, $4), ($1, $3, $5)`, [app, manager.id, member.id, new Date(now - 12 * 60_000), widestRecent(now)]);
  for (const [minutes, method, route, status] of [[12, "POST", "/api/v1/bookings", 201], [95, "PATCH", "/api/v1/bookings/bkg_1", 200], [300, "POST", "/api/v1/bookings", 409]] as const) {
    await sql(`INSERT INTO app_request (id, app_id, user_id, method, path, status, at) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
      id(), app, manager.id, method, route, status, new Date(now - minutes * 60_000),
    ]);
  }

  // An invite link to Sales, made through the Invite sheet so its token is a real one.
  const adminContext = await browser.newContext({ storageState: admin.state, timezoneId: TZ });
  const page = await adminContext.newPage();
  await page.goto(`/teams/${otherTeam}?tab=members&sheet=invite&how=link`);
  await waitForHydration(page);
  await page.locator("[data-shell=sheet]").getByRole("button", { name: /^Create link/ }).click();
  const link = page.locator('main span[title*="/join/"]').first();
  await expect(link).toBeVisible();
  const joinPath = new URL((await link.getAttribute("title")) ?? "").pathname;
  await adminContext.close();

  return {
    state: { admin: admin.state, manager: manager.state, member: member.state, booker: undefined },
    usernames: { manager: manager.username, member: member.username },
    teamSlug,
    intro,
    ids: { admin: admin.id, manager: manager.id, member: member.id },
    team,
    otherTeam,
    teamType,
    managedType: managed,
    managedCopy,
    memberType,
    form,
    teamSchedule,
    attribute,
    app,
    joinPath,
    personalForm,
    webhook: orgHook,
    memberSchedule,
    paymentToReview,
  };
}

