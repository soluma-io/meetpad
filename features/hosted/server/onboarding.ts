import { and, count, eq, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { booking, hostedAccount, type HostedAccountRow, instanceInvitation, oidcProvider, organizationDomain, schedule, scheduleRule, team, user } from "@/db/schema";
import { DEFAULT_EVENT_TYPE, type EventTypeForm, eventTypeFormSchema, slugify } from "@/features/event-types/schemas";
import { createEventType, EventTypeError } from "@/features/event-types/server/service";
import { DEFAULT_RULES } from "@/features/schedules/schemas";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { usernameSchema } from "@/features/settings/schemas";
import { updateProfile } from "@/features/settings/server/service";
import { hasSamlProvider } from "@/features/sso/server/lookup";
import { TeamError } from "@/features/teams/server/access";
import { createTeamEventType, setHosts } from "@/features/teams/server/event-types";
import { createTeam, joinTeam } from "@/features/teams/server/service";
import { type OrganizationStep, type RecordedStep, TEMPLATES, type TemplateId } from "../onboarding";

export type TemplatePerson = { id: string; role?: string | null; timeZone?: string | null };
export type TemplateInput = {
  template: TemplateId;
  /** In the administrator's language: this is what people booking will read. */
  title: string;
  /** The shared template's team is named after the organization and has its address. */
  organization: { name: string; slug: string };
  locations: EventTypeForm["locations"];
};

/** Runs one step of a template; `taken` when an earlier run of the same submit already did it. */
async function once<T>(step: () => Promise<T>): Promise<T | "taken"> {
  try {
    return await step();
  } catch (error) {
    if ((error instanceof EventTypeError || error instanceof TeamError) && error.code === "SLUG_TAKEN") return "taken";
    throw error;
  }
}

/**
 * The first event type, ready to book: hours to book in, the event type, and for a shared one its
 * team with the administrator as first host. All of it or none, one submit of a person's at a time;
 * a repeated one finds what the first made and leaves it as it is now.
 */
export async function applyTemplate(db: Database, person: TemplatePerson, input: TemplateInput): Promise<void> {
  const template = TEMPLATES.find((t) => t.id === input.template);
  if (!template) throw new Error("unknown template");
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`first-event:${person.id}`}))`);
    await makeFrom(tx, template, person, input);
  });
}

async function makeFrom(db: Database, template: (typeof TEMPLATES)[number], person: TemplatePerson, input: TemplateInput): Promise<void> {
  await ensureDefaultSchedule(db, person.id, person.timeZone ?? "UTC");
  const form = eventTypeFormSchema.parse({
    ...DEFAULT_EVENT_TYPE,
    title: input.title,
    slug: slugify(input.title),
    durationMinutes: template.minutes,
    locations: input.locations,
  });
  if (template.id !== "team") {
    await once(() => createEventType(db, person.id, form, { defaultReminder: true }));
    return;
  }

  const actor = { id: person.id, role: person.role === "admin" ? ("admin" as const) : ("user" as const) };
  const { name, slug } = input.organization;
  const made = await once(() => createTeam(db, person.id, { name: name.slice(0, 100), slug, logoUrl: null, brandColor: null }));
  const [found] = made === "taken" ? await db.select({ id: team.id }).from(team).where(eq(team.slug, slug)) : [{ id: made }];
  if (!found) throw new Error("the team is gone");
  await db.transaction((tx) => joinTeam(tx, found.id, person.id, { isManager: true }));
  const created = await once(() => createTeamEventType(db, actor, found.id, "round_robin", form));
  // Everyone who joins the team later takes turns too.
  if (created !== "taken") await setHosts(db, actor, found.id, created, { hosts: [], assignAll: true, roundRobinWindowDays: 30 });
}

/** Gives the administrator the address of their booking page. Null when it worked, else what is wrong with it. */
export async function claimUsername(db: Database, userId: string, wanted: string): Promise<string | null> {
  const parsed = usernameSchema.safeParse(wanted);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "This username is reserved";
  const saved = await updateProfile(db, userId, { username: parsed.data });
  return saved.ok ? null : "This username is already taken";
}

/** A first suggestion from a name ("Maya Chen" → maya-chen), or "" when nothing usable is in it. */
export function suggestUsername(name: string): string {
  // slugify answers "event" for a name without a Latin letter or digit.
  if (!/[a-z0-9]/i.test(name.normalize("NFKD"))) return "";
  const wanted = slugify(name).slice(0, 32).replace(/-+$/, "");
  return usernameSchema.safeParse(wanted).success ? wanted : "";
}

/** Remembers a setup step as done for the organization, once however often it is sent. */
export async function recordSetupStep(db: Database, organizationId: string, step: RecordedStep): Promise<void> {
  await db
    .update(hostedAccount)
    .set({ setupDone: sql`array_append(${hostedAccount.setupDone}, ${step})` })
    .where(and(eq(hostedAccount.organizationId, organizationId), sql`NOT (${step} = ANY(${hostedAccount.setupDone}))`));
}

const ruleKey = (r: { weekday: number; start: string; end: string }) => `${r.weekday} ${r.start.slice(0, 5)}-${r.end.slice(0, 5)}`;
const STANDARD_HOURS = DEFAULT_RULES.map(ruleKey).toSorted().join();

/**
 * Which of the organization's setup steps are done, read from what is there: other hours than the
 * ones everybody starts with, a booking (the link reached someone), a second person or an
 * invitation, a sign-in provider, a domain of their own. Or said to be done, where that is the only sign.
 */
export async function organizationSteps(
  db: Database,
  userId: string,
  { organizationId, setupDone }: Pick<HostedAccountRow, "organizationId" | "setupDone">,
): Promise<Record<OrganizationStep, boolean>> {
  const [rules, [bookings], [people], [invitations], oidc, saml, [domains]] = await Promise.all([
    db
      .select({ weekday: scheduleRule.weekday, start: scheduleRule.startTime, end: scheduleRule.endTime })
      .from(scheduleRule)
      .innerJoin(schedule, eq(schedule.id, scheduleRule.scheduleId))
      .where(and(eq(schedule.userId, userId), eq(schedule.isDefault, true))),
    db.select({ n: count() }).from(booking),
    db.select({ n: count() }).from(user),
    db.select({ n: count() }).from(instanceInvitation),
    db.select({ id: oidcProvider.organizationId }).from(oidcProvider),
    hasSamlProvider(db),
    // The one table here that every organization can read: the host directory needs all of it.
    db
      .select({ n: count() })
      .from(organizationDomain)
      .where(and(eq(organizationDomain.organizationId, organizationId), eq(organizationDomain.kind, "custom"))),
  ]);
  const said = (step: OrganizationStep) => setupDone.includes(step);
  return {
    hours: said("hours") || (rules.length > 0 && rules.map(ruleKey).toSorted().join() !== STANDARD_HOURS),
    share: said("share") || bookings.n > 0,
    invite: said("invite") || people.n > 1 || invitations.n > 0,
    sso: said("sso") || saml || oidc.length > 0,
    domain: said("domain") || domains.n > 0,
  };
}
