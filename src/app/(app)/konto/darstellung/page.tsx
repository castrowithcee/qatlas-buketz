import type { Metadata } from "next";
import { cookies } from "next/headers";
import { getLocale, getTranslations } from "next-intl/server";
import { TRANSLATION_COMPLETE } from "@/i18n/completeness";
import { LOCALES, SOURCE_LOCALE } from "@/i18n/locales";
import type { Locale } from "@/i18n/locales";
import { requireSession } from "@/lib/auth/page";
import { AppPage } from "@/app/_ui/app-page";
import { LanguageSwitch } from "@/app/_ui/language-switch";
import { OpenAsSetting } from "@/app/_ui/open-as";
import { PhoneBarSetting } from "@/app/_ui/phone-bar-setup";
import { THEME_COOKIE, themeOf } from "@/app/_ui/theme";
import { ThemeSwitch } from "@/app/_ui/theme-switch";
import { ownWorkspaces } from "../../own-workspaces";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("appearance");
  return { title: `${t("title")} – Qatlas One` };
}

export default async function AppearancePage() {
  await requireSession();
  const t = await getTranslations("appearance");
  const locale = await getLocale();
  const theme = themeOf((await cookies()).get(THEME_COOKIE)?.value);
  const workspaces = await ownWorkspaces();
  return (
    <AppPage title={t("title")}>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("colors")}</h2>
        <div className="self-start whitespace-nowrap">
          <ThemeSwitch initial={theme} compact />
        </div>
      </section>
      <section className="flex flex-col gap-3 noscript:hidden">
        <h2 className="text-base font-semibold">{t("language")}</h2>
        <div className="self-start">
          <LanguageSwitch
            label={t("language")}
            failed={t("saveFailed")}
            current={locale as Locale}
            options={LOCALES.map(({ code, name }) => ({
              id: code,
              label:
                TRANSLATION_COMPLETE || code === SOURCE_LOCALE
                  ? name
                  : t("incomplete", { name }),
            }))}
          />
        </div>
      </section>
      {workspaces.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">{t("openAs")}</h2>
          <p className="text-muted text-sm">{t("openAsNote")}</p>
          <OpenAsSetting />
        </section>
      )}
      {workspaces.length > 0 && (
        <section className="flex flex-col gap-3 noscript:hidden">
          <h2 className="text-base font-semibold">{t("phoneBar")}</h2>
          <PhoneBarSetting />
        </section>
      )}
    </AppPage>
  );
}
