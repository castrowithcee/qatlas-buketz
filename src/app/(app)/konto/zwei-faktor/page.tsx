import type { Metadata } from "next";
import Link from "next/link";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import { ADMIN_OVERVIEW_PATH, HOME_PATH } from "@/lib/auth/routes";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { StatusSign } from "@/app/_ui/status";
import { TotpSetup } from "./totp-setup";

export const metadata: Metadata = {
  title: "Zwei-Faktor-Anmeldung – Qatlas One",
};

export default async function TwoFactorPage() {
  const session = await requireSession();
  const status = await getInstanceAdminStatus(session.user.id);
  const next = status.admin ? ADMIN_OVERVIEW_PATH : HOME_PATH;
  return (
    <AppPage title="Zwei-Faktor-Anmeldung">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Zustand</h2>
        <p className="flex items-center gap-2 text-sm font-semibold">
          <StatusSign mark={status.totp ? "done" : "open"} />
          {status.totp ? "Eingerichtet" : "Nicht eingerichtet"}
        </p>
        <p className="text-muted text-sm">
          {status.totp
            ? "Beim Anmelden fragt Qatlas One nach dem Passwort zusätzlich nach einem Code aus deiner Authenticator-App oder einem deiner Backup-Codes. Hast du beides verloren, setzt ein Instanz-Admin den zweiten Faktor zurück."
            : "Ist sie eingerichtet, fragt Qatlas One beim Anmelden nach dem Passwort zusätzlich nach einem Code aus deiner Authenticator-App. Wer die Instanz oder einen Workspace verwaltet, braucht sie."}
        </p>
        {status.totp && (
          <Link href={next} className={`${buttonClass()} self-start`}>
            {status.admin ? "Zur Instanzverwaltung" : "Zur App"}
          </Link>
        )}
      </section>
      {!status.totp && (
        <>
          {status.admin && (
            <Notice>
              Für die Administration ist die Zwei-Faktor-Anmeldung Pflicht.
            </Notice>
          )}
          <TotpSetup next={next} />
        </>
      )}
    </AppPage>
  );
}
