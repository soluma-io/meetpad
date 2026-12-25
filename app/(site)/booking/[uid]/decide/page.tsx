import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { getDb } from "@/db/client";
import { DecisionForm } from "@/features/bookings/components/decision-form";
import { LocalTime } from "@/features/bookings/components/manage-booking";
import { titleIn } from "@/features/bookings/event-name";
import { findBookingByUid } from "@/features/bookings/server/service";
import { requestTime } from "@/lib/clock";
import { getEnv } from "@/lib/env";
import { verifyAction } from "@/lib/security/signed-links";

// The URL carries a signature: never send it as a referrer, never index it.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("decision.meta");
  return { title: t("title"), robots: { index: false }, referrer: "no-referrer" };
}

/**
 * Landing page of the one-click links in the host's request email (BKG-012). Opening it changes
 * nothing (mail scanners follow links); the host confirms with a button, and the server action
 * verifies the signature.
 */
export default async function DecidePage({ params, searchParams }: PageProps<"/booking/[uid]/decide">) {
  const { uid } = await params;
  const [t, words] = await Promise.all([getTranslations("decision.page"), getTranslations("bookings")]);
  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const action = one(query.action) === "reject" ? "reject" : "accept";
  const exp = one(query.exp);
  const sig = one(query.sig);
  const found = await findBookingByUid(getDb(), uid);
  if (!found || !exp || !sig) notFound();
  // Only a valid signature may see who booked (the uid alone is not a secret).
  const valid = verifyAction(getEnv().AUTH_SECRET, { subject: found.booking.id, action, expiresAt: Number(exp) }, sig, requestTime());
  if (!valid) {
    return (
      <main className="flex flex-1 flex-col items-center bg-muted medium:px-4 medium:py-12">
        <div data-public-card className="w-full max-w-[560px] rounded-xl border border-border bg-card p-6 max-medium:flex-1 max-medium:rounded-none max-medium:border-x-0">
          <Alert variant="destructive">
            <AlertDescription>{t("invalid")}</AlertDescription>
          </Alert>
        </div>
      </main>
    );
  }
  const { booking: b, attendees } = found;
  const booker = attendees.find((a) => !a.isGuest) ?? attendees[0];

  return (
    <main className="flex flex-1 flex-col items-center bg-muted medium:px-4 medium:py-12">
      <div data-public-card className="flex w-full max-w-[560px] flex-col gap-4 rounded-xl border border-border bg-card p-6 max-medium:flex-1 max-medium:rounded-none max-medium:border-x-0">
        <h1 data-type-exception className="text-xl font-semibold">
          {action === "reject" ? t("rejectTitle") : t("acceptTitle")}
        </h1>
        <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-4 gap-y-2 border-y border-border py-4">
          <dt className="text-muted-foreground">{t("what")}</dt>
          <dd className="font-medium">{titleIn(b, words)}</dd>
          <dt className="text-muted-foreground">{t("when")}</dt>
          <dd>
            <LocalTime start={b.startAt.getTime()} end={b.endAt.getTime()} />
          </dd>
          <dt className="text-muted-foreground">{t("invitee")}</dt>
          <dd>
            {booker?.name} ({booker?.email})
          </dd>
        </dl>
        {b.status === "pending" ? (
          <DecisionForm signed={{ uid, exp, sig }} initial={action} />
        ) : (
          <Alert>
            <AlertDescription>{b.status === "accepted" ? t("alreadyAccepted") : b.status === "rejected" ? t("alreadyRejected") : t("alreadyCancelled")}</AlertDescription>
          </Alert>
        )}
      </div>
    </main>
  );
}
