import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { ACCOUNT_NAME_MAX_LENGTH } from "@/lib/accounts/profile";
import { listOwnSessions } from "@/lib/accounts/sessions";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import { ADMIN_OVERVIEW_PATH, LICENSES_PATH } from "@/lib/auth/routes";
import { pushDeviceName } from "@/lib/notifications/push/devices";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { THEME_COOKIE, themeOf } from "@/app/_ui/theme";
import { ThemeSwitch } from "@/app/_ui/theme-switch";
import { timeZones } from "../workspaces/[id]/projekte/[projectId]/aufgaben/time-zones";
import { NameForm } from "./name-form";
import { PasswordButton } from "./password-button";
import { SessionTable } from "./session-table";
import { TimeZoneForm } from "./time-zone-form";

export const metadata: Metadata = { title: "Profil – Buketz" };

export default async function AccountPage() {
  const session = await requireSession();
  const { id, name, email } = session.user;
  const { admin } = await getInstanceAdminStatus(id);
  const theme = themeOf((await cookies()).get(THEME_COOKIE)?.value);
  const timeZone = await getTimeZone({ accountId: id });
  // A stored name can be an alias that the list leaves out.
  const zones = [...new Set([timeZone, ...timeZones()])];
  const date = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeZone,
  });
  const sessions = await listOwnSessions(session);
  return (
    <AppPage title="Profil">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Angaben</h2>
        <NameForm name={name} maxLength={ACCOUNT_NAME_MAX_LENGTH} />
        <p className="text-muted text-sm wrap-anywhere">
          Angemeldet als {email}. Die Adresse lässt sich nicht ändern.
        </p>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Passwort</h2>
        <p className="text-muted text-sm">
          Ein neues Passwort beendet alle anderen Sitzungen. Deine Tokens gelten
          weiter, außer du widerrufst sie dabei.
        </p>
        <PasswordButton />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Sitzungen</h2>
        <SessionTable
          accountId={id}
          sessions={sessions.map((one) => ({
            id: one.id,
            device: pushDeviceName(one.userAgent),
            since: date.format(one.createdAt),
            used: date.format(one.usedAt),
            current: one.current,
          }))}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Darstellung</h2>
        <ThemeSwitch initial={theme} />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Zeitzone</h2>
        <TimeZoneForm timeZone={timeZone} zones={zones} />
      </section>
      <div className="flex flex-wrap gap-3">
        {admin && (
          <Link href={ADMIN_OVERVIEW_PATH} className={buttonClass()}>
            Instanzverwaltung
          </Link>
        )}
        <Link href={LICENSES_PATH} className={buttonClass()}>
          Quellcode und Lizenzen
        </Link>
      </div>
    </AppPage>
  );
}
