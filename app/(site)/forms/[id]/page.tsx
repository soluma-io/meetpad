import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { BookingPaused } from "@/features/hosted/components/booking-paused";
import { bookingPaused } from "@/features/hosted/server/account";
import { pausedMetadata } from "@/features/hosted/server/pause";
import { PublicRoutingForm, RoutingMessage } from "@/features/routing-forms/components/public-form";
import { rawAnswersFromParams } from "@/features/routing-forms/schemas";
import { submitRoutingFormAction } from "@/features/routing-forms/server/actions";
import { getPublicForm, getResponseMessage } from "@/features/routing-forms/server/service";
import { brandStyle } from "@/features/instance/theme/brand-style";
import { cn } from "@/lib/cn";
import { parseEmbedOptions } from "@/lib/embed/protocol";

export async function generateMetadata({ params }: PageProps<"/forms/[id]">): Promise<Metadata> {
  const { id } = await params;
  const form = await getPublicForm(getDb(), id);
  const t = await getTranslations("manage.form");
  return { title: form?.name ?? t("notFound"), ...(await pausedMetadata(getDb())) };
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Public routing form (RTE-001, RTE-006). Query parameters named after the fields prefill the
 * answers, `?message=<responseId>` shows the message a headless submission resolved to, and
 * `?embed=1` renders the compact embed variant.
 */
export default async function RoutingFormPage({ params, searchParams }: PageProps<"/forms/[id]">) {
  const { id } = await params;
  const query = await searchParams;
  const db = getDb();
  const form = await getPublicForm(db, id);
  if (!form) notFound();

  const messageId = one(query.message);
  const message = messageId ? await getResponseMessage(db, id, messageId) : null;
  const embed = parseEmbedOptions(query);
  // The message an earlier submission ended in stays readable.
  if (!message && (await bookingPaused(db))) return <BookingPaused embed={embed} />;
  const theme = embed?.theme === "dark" ? "dark" : embed?.theme === "light" ? "light" : undefined;
  const brand = brandStyle(embed?.brand);

  return (
    <main className={cn("flex flex-1 flex-col items-center", embed ? "bg-background p-4 text-foreground" : "bg-muted medium:px-4 medium:py-12", theme)} style={brand}>
      <div
        data-public-card={embed ? undefined : true}
        className={cn(
          "w-full max-w-[560px] bg-card p-6",
          embed ? "rounded-none" : "rounded-xl border border-border max-medium:flex-1 max-medium:rounded-none max-medium:border-x-0",
        )}
      >
        {message ? (
          <RoutingMessage message={message} />
        ) : (
          <PublicRoutingForm
            formId={form.id}
            name={form.name}
            description={form.description}
            fields={form.fields}
            prefill={rawAnswersFromParams(form.fields, query)}
            embed={Boolean(embed)}
            submit={submitRoutingFormAction.bind(null, form.id)}
          />
        )}
      </div>
    </main>
  );
}
