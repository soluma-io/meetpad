import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { EditorFrame, SectionOnly } from "@/features/event-types/editor/editor-frame";
import { EditorHeader } from "@/features/event-types/editor/editor-header";
import { EditorSections } from "@/features/event-types/editor/editor-sections";
import { loadTeamEditor } from "@/features/event-types/editor/load";
import { editorBase, editorSectionKeys } from "@/features/event-types/editor/sections";
import { EditorFooter, EditorStateProvider } from "@/features/event-types/editor/state";
import { eventTypeToForm } from "@/features/event-types/form-input";
import { durationsOf } from "@/features/event-types/server/service";
import { teamEventTypeTarget } from "@/features/embed/targets";
import { HostsPanel } from "@/features/teams/components/hosts-panel";
import { ManagedPanel, type MemberValuesById } from "@/features/teams/components/managed-panel";
import { teamTabHref } from "@/features/teams/components/team-tabs";
import { LOCKABLE_FIELDS, type LockableField } from "@/features/teams/schemas";
import { deleteTeamEventTypeAction, saveHostsAction, saveManagedAction, saveTeamEventTypeAction } from "@/features/teams/server/actions";
import { sessionActor } from "@/features/teams/server/actor";
import { managedAssignment } from "@/features/teams/server/event-types";
import { listAttributes, loadMemberAttributes } from "@/features/attributes/server/service";
import { listMembers } from "@/features/teams/server/service";
import { organizationEnv } from "@/features/instance/server/service";
import { getEnv } from "@/lib/env";

/**
 * A team's event type editor (admins and the team's managers): the person's editor with the team's
 * sections, Hosts (collective, round robin) or Assignment (managed), in place of Recurring and
 * Workflows. See the person's layout. The hosts and assignments are forms of their own, drawn here
 * beside the main one (not by the section page) so their unsaved changes also survive moving
 * between sections; the editor's Save sends them along.
 */
export default async function TeamEventTypeEditorLayout({ params, children }: LayoutProps<"/teams/[id]/event-types/[eventTypeId]">) {
  const { id, eventTypeId } = await params;
  const editor = await loadTeamEditor(id, eventTypeId);
  if (!editor) notFound();
  const { user, team, et, managed } = editor;
  const t = await getTranslations("teams");
  // The organization's choices (the booking check in the preview), else the server's variables.
  const env = await organizationEnv(getDb(), getEnv());
  const kind = { kind: "team", managed } as const;
  const base = editorBase({ kind: "team", teamId: id, id: eventTypeId });
  const members = (await listMembers(getDb(), sessionActor(user), id)).map((m) => ({ userId: m.userId, name: m.name }));
  // The Assignment screen: who has a copy, who is in the way of its address, and what the attribute filter reads.
  const assignment = managed ? await managedAssignmentData(user, id, eventTypeId) : null;
  const embed = teamEventTypeTarget(team.slug, { slug: et.slug, title: et.title, durations: durationsOf(et), schedulingType: et.schedulingType });
  return (
    <EditorStateProvider
      // A template sends no schedule: one stored through the API never applied to its copies, and is cleared on save.
      initial={{ ...eventTypeToForm(et), ...(managed && { scheduleId: null }) }}
      calendarSettings={{ conflictCalendarIds: [], destinationCalendarId: null }}
      action={saveTeamEventTypeAction.bind(null, id, eventTypeId)}
      config={{
        team: true,
        managed,
        isNew: false,
        profileUrl: editor.profileUrl,
        hostName: team.name,
        schedules: editor.schedules,
        teamSchedulesHref: teamTabHref(team.id, "availability"),
        calendars: [],
        connections: [],
        meetingServerName: env.meetingServer?.name ?? null,
        paymentsAvailable: editor.payments,
        weekStart: editor.weekStart,
        // A managed template is never booked itself: each member's copy is.
        bookingTarget: managed ? null : { username: "", team: team.slug },
        noHosts: !managed && (et.assignAllTeamMembers ? members.length === 0 : et.hosts.length === 0),
        captcha: env.CAPTCHA === "altcha",
      }}
    >
      <EditorFrame
        header={
          <EditorHeader
            crumbs={[{ label: team.name, href: teamTabHref(team.id, "event-types") }, { label: et.title }]}
            status={t(`scheduling.${et.schedulingType ?? "collective"}`)}
            hiddenSwitch={!managed}
            menu={{
              title: et.title,
              previewUrl: managed ? null : `/team/${team.slug}/${et.slug}`,
              copyUrl: managed ? null : `${editor.profileUrl}/${et.slug}`,
              embedTarget: embed ? `teamEventType:${eventTypeId}` : null,
              remove: deleteTeamEventTypeAction.bind(null, id, eventTypeId),
            }}
          />
        }
        form={<EditorSections base={base} sections={editorSectionKeys(kind)} />}
        footer={<EditorFooter cancelHref={teamTabHref(team.id, "event-types")} />}
      >
        {managed ? (
          <SectionOnly section="assignment">
            <ManagedPanel
              inEditor
              members={members}
              assignees={et.hosts.map((h) => h.userId)}
              assignAll={et.assignAllTeamMembers}
              filter={et.assigneeFilter}
              {...assignment}
              lockedFields={et.lockedFields.filter((f): f is LockableField => f in LOCKABLE_FIELDS)}
              action={saveManagedAction.bind(null, id, eventTypeId)}
            />
          </SectionOnly>
        ) : (
          <SectionOnly section="hosts">
            <HostsPanel
              inEditor
              members={members}
              initial={et.hosts.map((h) => ({ userId: h.userId, isFixed: h.isFixed, weight: h.weight, priority: h.priority }))}
              initialAssignAll={et.assignAllTeamMembers}
              windowDays={et.roundRobinWindowDays}
              roundRobin={et.schedulingType === "round_robin"}
              action={saveHostsAction.bind(null, id, eventTypeId)}
            />
          </SectionOnly>
        )}
        {children}
      </EditorFrame>
    </EditorStateProvider>
  );
}

async function managedAssignmentData(user: Parameters<typeof sessionActor>[0], teamId: string, id: string) {
  const db = getDb();
  const actor = sessionActor(user);
  const [{ copies, clashes }, attributes, values] = [
    await managedAssignment(db, actor, teamId, id),
    await listAttributes(db, actor, teamId),
    await loadMemberAttributes(db, teamId),
  ];
  const memberValues: MemberValuesById = Object.fromEntries(
    [...values].map(([userId, byAttribute]) => [
      userId,
      Object.fromEntries([...byAttribute].map(([attributeId, v]) => [attributeId, { optionIds: v.optionIds, value: v.value }])),
    ]),
  );
  return { copies, clashes, attributes: attributes.map((a) => ({ id: a.id, name: a.name, type: a.type, options: a.options })), memberValues };
}
