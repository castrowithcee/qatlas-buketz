import type { Metadata } from "next";
import Link from "next/link";
import { listOwnSessions } from "@/lib/accounts/sessions";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { pushDeviceName } from "@/lib/notifications/push/devices";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { StatusSign } from "@/app/_ui/status";
import { PasswordButton } from "../password-button";
import { SessionList } from "../session-list";

export const metadata: Metadata = { title: "Sicherheit – Qatlas One" };

export default async function SecurityPage() {
  const session = await requireSession();
  const { id } = session.user;
  const { totp } = await getInstanceAdminStatus(id);
  const date = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeZone: await getTimeZone({ accountId: id }),
  });
  const sessions = await listOwnSessions(session);
  return (
    <AppPage title="Sicherheit">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Anmeldung</h2>
        <SettingsList label="Anmeldung">
          <PasswordButton />
          <SettingsRow
            title="Zwei-Faktor-Anmeldung"
            action={
              <Link href={TOTP_SETUP_PATH} className={buttonClass()}>
                {totp ? "Ansehen" : "Einrichten"}
              </Link>
            }
          >
            <span className="flex items-center gap-1.5">
              <StatusSign mark={totp ? "done" : "open"} />
              {totp ? "Eingerichtet" : "Nicht eingerichtet"}
            </span>
          </SettingsRow>
        </SettingsList>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Sitzungen</h2>
        <SessionList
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
    </AppPage>
  );
}
