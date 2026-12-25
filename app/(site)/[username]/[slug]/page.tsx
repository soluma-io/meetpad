import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { BookingPageView, openBookingPage } from "@/features/bookings/components/booking-page";
import { resolveBookingTarget, safeDecode } from "@/features/bookings/server/targets";
import { pausedMetadata } from "@/features/hosted/server/pause";

async function load(params: PageProps<"/[username]/[slug]">["params"]) {
  const { username, slug } = await params;
  return resolveBookingTarget(getDb(), { username: safeDecode(username), slug });
}

export async function generateMetadata({ params, searchParams }: PageProps<"/[username]/[slug]">): Promise<Metadata> {
  const target = await load(params);
  // A page that does not open (a link-only type without its link) is named like one that does not exist.
  const opens = target && (await openBookingPage(getDb(), target.eventType, await searchParams));
  // Reschedule and private links carry tokens in the URL: no referrer.
  return { title: target && opens ? `${target.eventType.title} · ${target.displayName}` : (await getTranslations("booking.meta"))("notFound"), referrer: "no-referrer", ...(await pausedMetadata(getDb())) };
}

/** Personal booking page, or a dynamic group's (`/ada+bob/intro`, TEAM-009). */
export default async function BookingPage({ params, searchParams }: PageProps<"/[username]/[slug]">) {
  const target = await load(params);
  if (!target) notFound();
  return <BookingPageView target={target} query={await searchParams} />;
}
