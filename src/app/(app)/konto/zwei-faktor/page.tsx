import type { Metadata } from "next";
import Link from "next/link";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import { ADMIN_PATH, HOME_PATH } from "@/lib/auth/routes";
import { AppPage } from "@/app/_ui/app-page";
import { Notice } from "@/app/_ui/form";
import { TotpSetup } from "./totp-setup";

export const metadata: Metadata = { title: "Zwei-Faktor-Anmeldung – Buketz" };

export default async function TwoFactorPage() {
  const session = await requireSession();
  const status = await getInstanceAdminStatus(session.user.id);
  const next = status.admin ? ADMIN_PATH : HOME_PATH;
  return (
    <AppPage title="Zwei-Faktor-Anmeldung">
      {status.totp ? (
        <>
          <Notice>Die Zwei-Faktor-Anmeldung ist eingerichtet.</Notice>
          <Link href={next} className="text-sm underline">
            Weiter
          </Link>
        </>
      ) : (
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
