import { BookOpen, Bug, Code } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { ConfigSection } from "@/components/config-page";
import { Kbd } from "@/components/ui/kbd";

/** Settings > Help: where the guide is, the keys the app answers to, and the running version. */
export async function HelpPage({ guideUrl, sourceUrl, version }: { guideUrl: string; sourceUrl: string; version: string }) {
  const t = await getTranslations("settings.help");
  const linkClass = "flex items-center gap-2 py-2 text-sm hover:underline underline-offset-4";
  const keys: [string, string][] = [
    ["⌘ K", t("keys.commands")],
    ["N", t("keys.new")],
    ["/", t("keys.search")],
    ["Esc", t("keys.close")],
    ["⌘ ↵", t("keys.save")],
  ];
  return (
    <>
      <ConfigSection id="guide-heading" title={t("guideTitle")} description={t("guideDescription")}>
        <div className="flex flex-col divide-y divide-border border-y border-border">
          <a href={guideUrl} target="_blank" rel="noopener" className={linkClass}>
            <BookOpen className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            {t("guide")}
          </a>
          <a href={`${sourceUrl}/issues`} target="_blank" rel="noopener" className={linkClass}>
            <Bug className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            {t("report")}
          </a>
        </div>
      </ConfigSection>
      <ConfigSection id="keys-heading" title={t("keysTitle")} description={t("keysDescription")}>
        <dl className="flex flex-col divide-y divide-border border-y border-border text-sm">
          {keys.map(([key, label]) => (
            <div key={key} className="flex items-center justify-between gap-4 py-2">
              <dt>{label}</dt>
              <dd><Kbd>{key}</Kbd></dd>
            </div>
          ))}
        </dl>
      </ConfigSection>
      <ConfigSection id="about-heading" title={t("aboutTitle")} description={t("aboutDescription", { version })}>
        <a href={sourceUrl} rel="noopener" className={`${linkClass} border-y border-border`}>
          <Code className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          {t("source")}
        </a>
      </ConfigSection>
    </>
  );
}
