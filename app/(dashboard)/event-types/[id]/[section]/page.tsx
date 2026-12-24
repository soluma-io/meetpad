import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { EmbedSheet } from "@/features/embed/components/embed-sheet";
import { eventTypeTarget } from "@/features/embed/targets";
import { PrivateLinksPanel } from "@/features/event-types/components/private-links-panel";
import { privateLinkItem } from "@/features/event-types/private-link-days";
import { AppsSection, WebhooksSection } from "@/features/event-types/editor/automation";
import { sectionLabelKey } from "@/features/event-types/editor/editor-nav-slot";
import { loadPersonalEditor } from "@/features/event-types/editor/load";
import { editorBase, editorSectionKeys, isSectionKey, sectionHref } from "@/features/event-types/editor/sections";
import { listPrivateLinks } from "@/features/event-types/server/private-links";
import { durationsOf } from "@/features/event-types/server/service";
import { webhooksCovering } from "@/features/webhooks/server/emit";
import { WorkflowsPanel } from "@/features/workflows/components/workflows-panel";
import { knownDefaults } from "@/features/workflows/server/defaults";
import { listWorkflows } from "@/features/workflows/server/service";
import { requestTime } from "@/lib/clock";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";

const KIND = { kind: "personal" } as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export async function generateMetadata({ params }: PageProps<"/event-types/[id]/[section]">): Promise<Metadata> {
  const { id, section } = await params;
  const editor = await loadPersonalEditor(id);
  const ts = await getTranslations("eventTypes.sections");
  if (!editor || !isSectionKey(section)) return {};
  return { title: `${editor.et.title} · ${ts(sectionLabelKey(section, KIND))}` };
}

/**
 * One section of a person's event type editor. Its fields are in the layout's form; this page adds
 * what the section manages besides them (workflows, private links, the accounts and webhooks it
 * uses) and the Embed sheet when the ⋮ opened it.
 */
export default async function EventTypeSectionPage({ params, searchParams }: PageProps<"/event-types/[id]/[section]">) {
  const { id, section } = await params;
  if (!isSectionKey(section) || !editorSectionKeys(KIND).includes(section)) notFound();
  const editor = await loadPersonalEditor(id);
  if (!editor) notFound();
  const { user, et } = editor;
  const query = await searchParams;
  const db = getDb();
  const embed = eventTypeTarget(user.username, { slug: et.slug, title: et.title, durations: durationsOf(et) });
  const sheet = first(query.embed) === `eventType:${id}` && embed && (
    <EmbedSheet target={embed} closeHref={sectionHref(editorBase({ kind: "personal", id }), section)} />
  );

  let extra: React.ReactNode = null;
  if (section === "workflows") {
    const workflows = await listWorkflows(db, user.id, id);
    extra = (
      <WorkflowsPanel
        inEditor
        scope={{ kind: "event_type", id }}
        defaults={knownDefaults()}
        workflows={workflows.map(({ id: wid, name, trigger, offsetMinutes, recipient, address, subject, body, enabled, isDefault }) => ({
          id: wid, name, trigger, offsetMinutes, recipient, address, subject, body, enabled, isDefault,
        }))}
      />
    );
  } else if (section === "privacy") {
    const links = await listPrivateLinks(db, cipherFromEnv(getEnv()), user.id, id);
    const now = requestTime();
    extra = (
      <PrivateLinksPanel
        eventTypeId={id}
        linkOnly={et.linkOnly}
        links={links.map((l) =>
          privateLinkItem(l, { url: `${editor.profileUrl}/${et.slug}?link=${encodeURIComponent(l.token)}`, now, timeZone: user.timeZone }),
        )}
      />
    );
  } else if (section === "apps") {
    extra = <AppsSection connections={editor.connections} team={false} />;
  } else if (section === "webhooks") {
    const hooks = await webhooksCovering(db, id, user.id);
    extra = <WebhooksSection hooks={hooks} manageHref={user.role === "admin" ? `/settings/integrations?tab=webhooks&scope=event-type:${id}` : null} />;
  }
  return (
    <>
      {extra}
      {sheet}
    </>
  );
}
