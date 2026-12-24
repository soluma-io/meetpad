import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import type { UserPageData } from "./user-page";

// The page's buttons reach the router and server actions; neither plays a part in what it shows.
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, refresh: () => {}, push: () => {} }), usePathname: () => "/settings/users/u1" }));
vi.mock("../server/actions", () => ({ deleteUserAction: async () => ({}), setUserDisabledAction: async () => ({}), setUserRoleAction: async () => ({}) }));
vi.mock("@/features/impersonation/components/start-impersonation", () => ({ StartImpersonation: () => null }));
// The frame is the shell's header and width; the page's own content is what this test reads.
vi.mock("@/features/settings/components/settings-frame", () => ({ SettingsFrame: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/features/account/server/two-factor-actions", () => ({ resetTwoFactorAction: async () => ({}) }));

const { UserPage } = await import("./user-page");

const user = (over: Partial<UserPageData> = {}): UserPageData => ({
  id: "u1",
  name: "Ada Lovelace",
  email: "ada@example.com",
  username: "ada",
  image: null,
  role: "user",
  disabled: false,
  emailVerified: true,
  twoFactorEnabled: false,
  impersonationConsent: "none",
  joined: "Jan 4, 2027",
  lastActive: "Jan 5, 2027",
  ...over,
});

const render = (data: UserPageData, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={MESSAGES[locale]}>
      <UserPage user={data} teams={[]} self={false} />
    </NextIntlClientProvider>,
  );

/** The line under the name and address: the account's status, then its sign-in activity. */
const statusLine = (html: string) => html.match(/<span class="text-xs[^"]*">([^<]*)<\/span>/)?.[1];

describe("an account's page in Settings > Users", () => {
  it("starts the status line with a capital, as the users list writes the status", () => {
    expect(statusLine(render(user()))).toMatch(/^Active · Last active Jan 5, 2027\./);
    expect(statusLine(render(user({ disabled: true })))).toMatch(/^Disabled · /);
    expect(statusLine(render(user({ emailVerified: false })))).toMatch(/^Unverified · /);
  });

  it("does so in German too", () => {
    expect(statusLine(render(user(), "de"))).toMatch(/^Aktiv · /);
    expect(statusLine(render(user({ disabled: true }), "de"))).toMatch(/^Deaktiviert · /);
  });

  it("keeps the status in lower case inside the admin actions' sentence", () => {
    expect(render(user())).toContain("This account is active.");
    expect(render(user(), "de")).toContain("Dieses Konto ist aktiv.");
  });
});
