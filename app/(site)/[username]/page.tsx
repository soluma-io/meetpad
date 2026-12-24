import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { EventTypeList } from "@/features/bookings/components/event-type-list";
import { groupUsernames, resolveBookingTarget, safeDecode } from "@/features/bookings/server/targets";
import { findPublicHost, listPublicEventTypes } from "@/features/event-types/server/service";
import { BookingPaused } from "@/features/hosted/components/booking-paused";
import { bookingPaused } from "@/features/hosted/server/account";
import { pausedMetadata } from "@/features/hosted/server/pause";
import { AwayNotice } from "@/features/out-of-office/components/away-notice";
import { forwardFor } from "@/features/out-of-office/server/forward";
import { requestTime } from "@/lib/clock";

type Loaded = {
  heading: string;
  basePath: string;
  eventTypes: Awaited<ReturnType<typeof listPublicEventTypes>>;
  /** A person's page (not a group's): who they are, for the away notice. */
  host?: { id: string; timeZone: string };
};

/**
 * A person's profile (BKG-001), or a dynamic group (`/ada+bob`, TEAM-009) listing the first
 * person's event types that a group can book together.
 */
async function load(raw: string): Promise<Loaded | null> {
  const db = getDb();
  const value = safeDecode(raw);
  const group = groupUsernames(value);
  const host = await findPublicHost(db, group ? group[0] : value);
  if (!host) return null;
  const eventTypes = await listPublicEventTypes(db, host.id);
  if (!group) return { heading: host.name, basePath: `/${host.username}`, eventTypes, host: { id: host.id, timeZone: host.timeZone } };
  const bookable = await Promise.all(eventTypes.map((et) => resolveBookingTarget(db, { username: value, slug: et.slug })));
  const targets = bookable.filter((t) => t !== null);
  if (!targets.length) return null;
  return { heading: targets[0].displayName, basePath: targets[0].basePath, eventTypes: targets.map((t) => t.eventType) };
}

export async function generateMetadata({ params }: PageProps<"/[username]">): Promise<Metadata> {
  const found = await load((await params).username);
  return { title: found ? found.heading : (await getTranslations("booking.meta"))("notFound"), ...(await pausedMetadata(getDb())) };
}

export default async function ProfilePage({ params, searchParams }: PageProps<"/[username]">) {
  const found = await load((await params).username);
  if (!found) notFound();
  if (await bookingPaused(getDb())) return <BookingPaused />;
  const { lang: raw } = await searchParams;
  const lang = typeof raw === "string" ? raw : undefined;
  // The notice of the person's booking pages (AVL-009), by the same rule: only while they send people to a teammate.
  const away = found.host ? await forwardFor(getDb(), found.host.id, null, requestTime()) : null;
  return (
    <EventTypeList
      heading={found.heading}
      basePath={found.basePath}
      eventTypes={found.eventTypes}
      lang={lang}
      notice={away && found.host ? <AwayNotice hostName={found.heading} notice={away} timeZone={found.host.timeZone} lang={lang} /> : undefined}
    />
  );
}
