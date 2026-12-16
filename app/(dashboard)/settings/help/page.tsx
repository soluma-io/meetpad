import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { HelpPage } from "@/features/settings/components/help-page";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
import { requireUser } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";
import { userGuideUrl } from "@/lib/help";
import pkg from "@/package.json";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("settings.nav.sections"))("help") };
}

/** Settings > Help: the user guide, the keyboard, and which MeetPad this is. */
export default async function SettingsHelpPage() {
  await requireUser();
  const source = getEnv().SOURCE_URL.replace(/\/+$/, "");
  return (
    <SettingsFrame>
      <HelpPage guideUrl={userGuideUrl(pkg.version, source)} sourceUrl={source} version={pkg.version} />
    </SettingsFrame>
  );
}
