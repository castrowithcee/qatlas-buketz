import type { Metadata } from "next";
import { cookies } from "next/headers";
import { requireSession } from "@/lib/auth/page";
import { AppPage } from "@/app/_ui/app-page";
import { OpenAsSetting } from "@/app/_ui/open-as";
import { PhoneBarSetting } from "@/app/_ui/phone-bar-setup";
import { THEME_COOKIE, themeOf } from "@/app/_ui/theme";
import { ThemeSwitch } from "@/app/_ui/theme-switch";
import { ownWorkspaces } from "../../own-workspaces";

export const metadata: Metadata = { title: "Darstellung – Qatlas One" };

export default async function AppearancePage() {
  await requireSession();
  const theme = themeOf((await cookies()).get(THEME_COOKIE)?.value);
  const workspaces = await ownWorkspaces();
  return (
    <AppPage title="Darstellung">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Farben</h2>
        <div className="self-start whitespace-nowrap">
          <ThemeSwitch initial={theme} compact />
        </div>
      </section>
      {workspaces.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">
            Aufgaben und Einträge öffnen als
          </h2>
          <p className="text-muted text-sm">Auf dem Handy immer im Vollbild.</p>
          <OpenAsSetting />
        </section>
      )}
      {workspaces.length > 0 && (
        <section className="flex flex-col gap-3 noscript:hidden">
          <h2 className="text-base font-semibold">Leiste auf dem Handy</h2>
          <PhoneBarSetting />
        </section>
      )}
    </AppPage>
  );
}
