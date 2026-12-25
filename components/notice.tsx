import { Info, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/shell/empty-state";
import { PageFrame } from "@/components/shell/page-frame";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmbedReady } from "@/features/hosted/components/embed-ready";
import { brandStyle } from "@/features/instance/theme/brand-style";
import { cn } from "@/lib/cn";
import type { EmbedOptions } from "@/lib/embed/protocol";

/**
 * Where a notice stands, from the layout around it:
 * - `public`: a signed-out page of its own, the muted ground and one 560 px card (on a phone the card
 *   is the page);
 * - `card`: inside the sign-in frame (app/(auth)/layout.tsx), which has the ground and the card's place;
 * - `shell`: inside the app, the one page frame with its top bar, the notice as the shell's empty state.
 */
export type NoticeFrame = "public" | "card" | "shell";

/**
 * The one page that says something stands in a page's place: nothing at the address, an error, an
 * organization the platform turned off, booking paused. A heading, a line or two, at most one way on.
 * Server and Client Components both use it (the error pages are Client Components).
 *
 * Inside an embed (`embed`, from the page's `?embed=1`) the public frame becomes the embed's: the same card
 * on the embed's own ground, theme and brand colour, and the embedding page is told the frame is there and
 * how tall it is, as the booking page itself does. Only that: a notice never reports a booking.
 */
export function Notice({
  frame = "public",
  heading,
  lines = [],
  action,
  icon,
  embed = null,
}: {
  frame?: NoticeFrame;
  heading: string;
  /** What happened, said plainly, and what to do: a sentence each, plain text (an operator's own text keeps its line breaks). */
  lines?: string[];
  /** The one way on (a link or a button), if there is one. */
  action?: ReactNode;
  /** The empty state's icon inside the app. */
  icon?: LucideIcon;
  /** The embed the page is shown in (`public` only), or null. */
  embed?: EmbedOptions | null;
}) {
  if (frame === "shell") {
    return (
      <PageFrame kind="list" header={<PageHeader />}>
        <EmptyState icon={icon ?? Info} title={heading} action={action}>
          {lines.length > 0 ? lines.join(" ") : undefined}
        </EmptyState>
      </PageFrame>
    );
  }
  if (frame === "card") {
    return (
      <Card data-notice>
        <CardHeader>
          <CardTitle>
            <h1 data-type-exception className="text-xl font-semibold">
              {heading}
            </h1>
          </CardTitle>
          {lines.length > 0 && (
            <CardDescription className="flex flex-col gap-2">
              {lines.map((line, i) => (
                <span key={i} className="whitespace-pre-line">
                  {line}
                </span>
              ))}
            </CardDescription>
          )}
        </CardHeader>
        {action && <CardContent>{action}</CardContent>}
      </Card>
    );
  }
  const theme = embed?.theme === "dark" || embed?.theme === "light" ? embed.theme : undefined;
  return (
    <main
      className={cn(
        "flex flex-1 flex-col items-center",
        embed ? "bg-background p-4 text-foreground" : "bg-muted medium:px-4 medium:py-12",
        theme,
      )}
      style={brandStyle(embed?.brand)}
    >
      {embed && <EmbedReady />}
      <div
        data-public-card={embed ? undefined : true}
        data-notice
        className={cn(
          "flex w-full max-w-[560px] flex-col gap-2 bg-card p-6",
          embed
            ? "rounded-none"
            : "rounded-xl border border-border max-medium:flex-1 max-medium:rounded-none max-medium:border-x-0",
        )}
      >
        <h1 data-type-exception className="text-xl font-semibold">
          {heading}
        </h1>
        {lines.map((line, i) => (
          <p key={i} className="whitespace-pre-line text-muted-foreground">
            {line}
          </p>
        ))}
        {action && <div className="pt-2">{action}</div>}
      </div>
    </main>
  );
}
