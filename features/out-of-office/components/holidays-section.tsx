"use client";

import { useTranslations } from "next-intl";
import { ConfigField, ConfigForm, CONFIG_FIELD_CLASS, lockProps, SwitchList } from "@/components/config-fields";
import { ConfigSection } from "@/components/config-page";
import { VIEW_ONLY_ID, viewOnlyReason } from "@/components/locked-reason";
import { Combobox } from "@/components/ui/combobox";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import type { SaveOutcome } from "@/lib/autosave";
import { useServerText } from "@/lib/i18n/server-text-client";
import { useAutosave } from "@/lib/use-autosave";
import { saveHolidaysAction } from "../server/holiday-actions";

/** `countryCode` "" is None; `disabledDates` are the holidays the person works. */
type Setting = { countryCode: string; disabledDates: string[] };

/**
 * A country's public holidays, each a day off unless its switch says the person works. Every change
 * saves the whole setting at once, one save after another, so two quick flips both hold; a refused
 * save says why under the country and puts the switch back.
 */
export function HolidaysSection({ setting, countries, holidays, listedFor, timeZone, viewOnly }: {
  setting: Setting;
  countries: readonly { code: string; name: string }[];
  /** The coming holidays of `listedFor`; `day` is the date as the person reads it. */
  holidays: readonly { date: string; name: string; day: string }[];
  listedFor: string;
  timeZone: string;
  /** Why every control is off: an admin signed in as the member, who allowed looking only. */
  viewOnly?: string;
}) {
  const lockedBy = viewOnly && VIEW_ONLY_ID;
  const t = useTranslations("availability.timeOff.holidays");
  const offline = useTranslations("ui.saveFooter")("offline");
  const st = useServerText();
  const form = useAutosave<{ setting: Setting }>(
    { setting },
    async ({ setting: { countryCode, disabledDates } }): Promise<SaveOutcome> => {
      const data = new FormData();
      data.set("countryCode", countryCode);
      for (const date of disabledDates) data.append("disabledDates", date);
      try {
        const result = await saveHolidaysAction({ status: "idle" }, data);
        return result.status === "error" ? { ok: false, message: st(result.message) } : { ok: true };
      } catch {
        return { ok: false, message: offline };
      }
    },
    { refused: "putBack" },
  );
  const { countryCode, disabledDates } = form.values.setting;
  const error = form.errors.setting;
  // On top of the setting as it is now: a second flip may come before the first one is drawn.
  const flip = (date: string, off: boolean) => {
    const now = form.current().setting;
    const others = now.disabledDates.filter((d) => d !== date);
    form.set("setting", { ...now, disabledDates: off ? others : [...others, date] });
  };
  // Without a country nothing is stored, so the days worked in between are not kept either.
  const pickCountry = (code: string) => {
    const now = form.current().setting;
    if (code !== now.countryCode) form.set("setting", { countryCode: code, disabledDates: code === "" ? [] : now.disabledDates });
  };

  return (
    <ConfigForm form={form}>
      {viewOnlyReason(viewOnly)}
      <ConfigSection id="holidays-heading" title={t("title")} description={t("description", { zone: timeZone.replaceAll("_", " ") })}>
        <ConfigField name="holiday-country" label={t("country")} error={error}>
          <Combobox
            id="holiday-country"
            options={[{ value: "", label: t("none") }, ...countries.map(({ code, name }) => ({ value: code, label: name }))]}
            value={countryCode}
            onValueChange={pickCountry}
            searchPlaceholder={t("searchCountries")}
            className={CONFIG_FIELD_CLASS}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "holiday-country-error" : undefined}
            {...lockProps("holiday-country", { lockedBy }, undefined, error)}
          />
        </ConfigField>
        {countryCode !== "" &&
          (listedFor !== countryCode ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner aria-hidden /> {t("loading")}
            </p>
          ) : holidays.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noneListed")}</p>
          ) : (
            <SwitchList>
              {holidays.map(({ date, name, day }) => {
                const off = !disabledDates.includes(date);
                return (
                  <div key={date} data-testid="holiday-row" className="flex min-h-14 items-center gap-3 px-3 py-2">
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-sm font-medium break-words">{name}</span>
                      <span className="text-xs text-muted-foreground">{day}</span>
                    </span>
                    <span aria-hidden className="shrink-0 text-xs text-muted-foreground">{off ? t("off") : t("working")}</span>
                    <Switch checked={off} onCheckedChange={(checked) => flip(date, checked)} aria-label={t("switch", { name, day })} {...lockProps(date, { lockedBy })} />
                  </div>
                );
              })}
            </SwitchList>
          ))}
      </ConfigSection>
    </ConfigForm>
  );
}
