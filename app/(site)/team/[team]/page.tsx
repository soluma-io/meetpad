import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { EventTypeList } from "@/features/bookings/components/event-type-list";
import { BookingPaused } from "@/features/hosted/components/booking-paused";
import { bookingPaused } from "@/features/hosted/server/account";
import { pausedMetadata } from "@/features/hosted/server/pause";
import { findPublicTeam, listPublicTeamEventTypes } from "@/features/teams/server/event-types";

export async function generateMetadata({ params }: PageProps<"/team/[team]">): Promise<Metadata> {
  const team = await findPublicTeam(getDb(), (await params).team);
  return { title: team ? team.name : (await getTranslations("booking.meta"))("notFound"), ...(await pausedMetadata(getDb())) };
}

/** Public team page listing its bookable event types (TEAM-001). */
export default async function TeamPage({ params, searchParams }: PageProps<"/team/[team]">) {
  const db = getDb();
  const team = await findPublicTeam(db, (await params).team);
  if (!team) notFound();
  if (await bookingPaused(db)) return <BookingPaused />;
  const eventTypes = await listPublicTeamEventTypes(db, team.id);
  const { lang } = await searchParams;
  return (
    <EventTypeList
      heading={team.name}
      logoUrl={team.logoUrl}
      basePath={`/team/${team.slug}`}
      eventTypes={eventTypes}
      lang={typeof lang === "string" ? lang : undefined}
    />
  );
}
