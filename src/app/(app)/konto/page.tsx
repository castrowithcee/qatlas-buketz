import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import {
  ADMIN_OVERVIEW_PATH,
  API_TOKENS_PATH,
  LICENSES_PATH,
  TOTP_SETUP_PATH,
} from "@/lib/auth/routes";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { SignOutButton } from "@/app/_ui/sign-out-button";
import { THEME_COOKIE, themeOf } from "@/app/_ui/theme";
import { ThemeSwitch } from "@/app/_ui/theme-switch";
import { timeZones } from "../workspaces/[id]/projekte/[projectId]/aufgaben/time-zones";
import { TimeZoneForm } from "./time-zone-form";

export const metadata: Metadata = { title: "Konto – Buketz" };

export default async function AccountPage() {
  const session = await requireSession();
  const { admin } = await getInstanceAdminStatus(session.user.id);
  const theme = themeOf((await cookies()).get(THEME_COOKIE)?.value);
  const timeZone = await getTimeZone({ accountId: session.user.id });
  // A stored name can be an alias that the list leaves out.
  const zones = [...new Set([timeZone, ...timeZones()])];
  return (
    <AppPage title="Konto">
      <p className="text-muted text-sm wrap-anywhere">
        Angemeldet als {session.user.email}
      </p>
      <ThemeSwitch initial={theme} />
      <TimeZoneForm timeZone={timeZone} zones={zones} />
      <div className="flex flex-wrap gap-3">
        <Link href={TOTP_SETUP_PATH} className={buttonClass()}>
          Zwei-Faktor-Anmeldung
        </Link>
        <Link href={API_TOKENS_PATH} className={buttonClass()}>
          API-Tokens
        </Link>
        {admin && (
          <Link href={ADMIN_OVERVIEW_PATH} className={buttonClass()}>
            Administration
          </Link>
        )}
        <Link href={LICENSES_PATH} className={buttonClass()}>
          Quellcode und Lizenzen
        </Link>
        <SignOutButton accountId={session.user.id} />
      </div>
    </AppPage>
  );
}
