import { notFound } from "next/navigation";
import { EditorFrame } from "@/features/event-types/editor/editor-frame";
import { EditorHeader } from "@/features/event-types/editor/editor-header";
import { EditorSections } from "@/features/event-types/editor/editor-sections";
import { ManagedNotice } from "@/features/event-types/editor/managed-notice";
import { loadPersonalEditor } from "@/features/event-types/editor/load";
import { editorBase, editorSectionKeys } from "@/features/event-types/editor/sections";
import { EditorFooter, EditorStateProvider } from "@/features/event-types/editor/state";
import { eventTypeToForm } from "@/features/event-types/form-input";
import { deleteEventTypeAction, duplicateEventTypeAction, saveEventTypeAction } from "@/features/event-types/server/actions";
import { durationsOf } from "@/features/event-types/server/service";
import { eventTypeTarget } from "@/features/embed/targets";
import { getDb } from "@/db/client";
import { organizationEnv } from "@/features/instance/server/service";
import { lockedKeys } from "@/features/teams/managed";
import { sessionActor } from "@/features/teams/server/actor";
import { copyLock } from "@/features/teams/server/copy-locks";
import { getEnv } from "@/lib/env";

/**
 * A person's event type editor (docs/04-development/ui-shell.md, kind `editor`). The form lives here,
 * above the section pages, so what is typed stays while moving between sections; each section is
 * its own address under it, and the sidebar is the editor's own nav (the `@nav` slot).
 */
export default async function EventTypeEditorLayout({ params, children }: LayoutProps<"/event-types/[id]">) {
  const { id } = await params;
  const editor = await loadPersonalEditor(id);
  if (!editor) notFound();
  const { user, et, parent } = editor;
  // The organization's choices (the booking check in the preview), else the server's variables.
  const env = await organizationEnv(getDb(), getEnv());
  // A team's managed copy: delete and duplicate are the team's managers' (the server refuses them too).
  const lockedBy = (await copyLock(getDb(), sessionActor(user), et.parentId))?.team ?? null;
  const base = editorBase({ kind: "personal", id });
  const embed = eventTypeTarget(user.username, { slug: et.slug, title: et.title, durations: durationsOf(et) });
  return (
    <EditorStateProvider
      initial={eventTypeToForm(et)}
      calendarSettings={editor.calendarSettings}
      action={saveEventTypeAction.bind(null, id)}
      config={{
        team: false,
        isNew: false,
        profileUrl: editor.profileUrl,
        hostName: editor.hostName,
        schedules: editor.schedules,
        calendars: editor.calendars,
        connections: editor.connections,
        meetingServerName: env.meetingServer?.name ?? null,
        paymentsAvailable: editor.payments,
        weekStart: editor.weekStart,
        bookingTarget: user.username ? { username: user.username } : null,
        captcha: env.CAPTCHA === "altcha",
        locks: parent ? { team: parent.teamName, keys: [...lockedKeys(parent.lockedFields)] } : undefined,
      }}
    >
      <EditorFrame
        header={
          <EditorHeader
            crumbs={[{ label: et.title }]}
            menu={{
              title: et.title,
              previewUrl: user.username ? `/${user.username}/${et.slug}` : null,
              copyUrl: user.username ? `${editor.profileUrl}/${et.slug}` : null,
              embedTarget: embed ? `eventType:${id}` : null,
              duplicate: duplicateEventTypeAction.bind(null, id),
              remove: deleteEventTypeAction.bind(null, id),
              lockedBy,
            }}
          />
        }
        form={
          <>
            <ManagedNotice />
            <EditorSections base={base} sections={editorSectionKeys({ kind: "personal" })} />
          </>
        }
        footer={<EditorFooter cancelHref="/event-types" />}
      >
        {children}
      </EditorFrame>
    </EditorStateProvider>
  );
}
