import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { BookingPageView, openBookingPage } from "@/features/bookings/components/booking-page";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { pausedMetadata } from "@/features/hosted/server/pause";

async function load(params: PageProps<"/team/[team]/[slug]">["params"]) {
  const { team, slug } = await params;
  return resolveBookingTarget(getDb(), { team, slug });
}

export async function generateMetadata({ params, searchParams }: PageProps<"/team/[team]/[slug]">): Promise<Metadata> {
  const target = await load(params);
  // A page that does not open (a link-only type without its link) is named like one that does not exist.
  const opens = target && (await openBookingPage(getDb(), target.eventType, await searchParams));
  return { title: target && opens ? `${target.eventType.title} · ${target.displayName}` : (await getTranslations("booking.meta"))("notFound"), referrer: "no-referrer", ...(await pausedMetadata(getDb())) };
}

/** A team's collective or round-robin booking page (TEAM-001/004/005). */
export default async function TeamBookingPage({ params, searchParams }: PageProps<"/team/[team]/[slug]">) {
  const target = await load(params);
  if (!target) notFound();
  return <BookingPageView target={target} query={await searchParams} />;
}
