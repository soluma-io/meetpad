import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { AppPage } from "@/features/apps/components/app-page";
import { dateIn, dateTimeIn, viewerPrefs } from "@/features/apps/components/viewer-time";
import { APP_REQUESTS_SHOWN, getApp, listAppRequests, listAppUsage } from "@/features/apps/server/service";
import { API_SCOPES } from "@/lib/api/keys";
import { requireAdmin } from "@/lib/auth/session";

export async function generateMetadata({ params }: PageProps<"/settings/integrations/apps/[id]">): Promise<Metadata> {
  // The title names the app, so the guard comes first here too: a member gets no name.
  await requireAdmin();
  const app = await getApp(getDb(), (await params).id);
  return { title: app?.name ?? (await getTranslations("integrations.apps"))("title") };
}

/** Administration / Integrations / <app>: its name and scopes (editable), whom it acted for, its latest writes, Rotate secret and Revoke. */
export default async function AppAdminPage({ params }: PageProps<"/settings/integrations/apps/[id]">) {
  const admin = await requireAdmin();
  const { id } = await params;
  const db = getDb();
  const app = await getApp(db, id);
  if (!app) notFound();
  const [people, writes, prefs] = await Promise.all([
    listAppUsage(db, app.id),
    listAppRequests(db, app.id),
    viewerPrefs(db, admin.id),
  ]);
  const when = dateTimeIn(prefs);
  const day = dateIn(prefs);
  return (
    <AppPage
      app={{
        id: app.id,
        name: app.name,
        scopes: app.scopes,
        installedOn: day(app.createdAt),
        revokedOn: app.revokedAt ? day(app.revokedAt) : null,
      }}
      people={people.map((p) => ({ userId: p.userId, name: p.name, email: p.email, lastUsed: when(p.lastUsedAt) }))}
      writes={writes.map((w) => ({
        id: w.id,
        at: when(w.at),
        atIso: w.at.toISOString(),
        name: w.name,
        method: w.method,
        path: w.path,
        status: w.status,
      }))}
      shown={APP_REQUESTS_SHOWN}
      scopes={API_SCOPES}
    />
  );
}
