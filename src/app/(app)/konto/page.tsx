import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ACCOUNT_NAME_MAX_LENGTH } from "@/lib/accounts/profile";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import { ADMIN_OVERVIEW_PATH, LICENSES_PATH } from "@/lib/auth/routes";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { timeZones } from "../workspaces/[id]/projekte/[projectId]/aufgaben/time-zones";
import { NameForm } from "./name-form";
import { TimeZoneForm } from "./time-zone-form";

export const metadata: Metadata = { title: "Profil – Buketz" };

/** Name beside its value from a tablet on. The inputs carry their own labels. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-3 gap-y-1 sm:grid-cols-[9.5rem_minmax(0,1fr)]">
      <p
        aria-hidden="true"
        className="text-muted sm:min-h-target flex items-center text-sm"
      >
        {label}
      </p>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export default async function AccountPage() {
  const session = await requireSession();
  const { id, name, email } = session.user;
  const { admin } = await getInstanceAdminStatus(id);
  const timeZone = await getTimeZone({ accountId: id });
  // A stored name can be an alias that the list leaves out.
  const zones = [...new Set([timeZone, ...timeZones()])];
  return (
    <AppPage title="Profil">
      <div className="flex flex-col gap-4">
        <Row label="Name">
          <NameForm name={name} maxLength={ACCOUNT_NAME_MAX_LENGTH} />
        </Row>
        <Row label="E-Mail">
          <p className="sm:min-h-target flex flex-col justify-center text-sm wrap-anywhere">
            <span>
              <span className="sr-only">E-Mail: </span>
              {email}
            </span>
            <span className="text-muted">
              Die Adresse lässt sich nicht ändern.
            </span>
          </p>
        </Row>
        <Row label="Zeitzone">
          <TimeZoneForm timeZone={timeZone} zones={zones} />
        </Row>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href={LICENSES_PATH}
          className="text-accent min-h-target inline-flex items-center text-sm underline"
        >
          Quellcode und Lizenzen
        </Link>
        {admin && (
          <Link href={ADMIN_OVERVIEW_PATH} className={buttonClass()}>
            Instanzverwaltung
          </Link>
        )}
      </div>
    </AppPage>
  );
}
