import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { ADMIN_SCAN_PATH } from "@/lib/auth/routes";
import {
  getScanOverview,
  listFileFindings,
  type ScanOverview,
} from "@/lib/files/findings";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { signatureAge } from "./signature-age";

export const metadata: Metadata = { title: "Virenscan – Qatlas One" };

const FINDINGS_PER_PAGE = 50;
// At most 18 digits, so that the value always fits the bigint of the database.
const FINDING_ID = /^[1-9]\d{0,17}$/;
const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "medium",
});

export default async function VirusScanPage({
  searchParams,
}: {
  searchParams: Promise<{ vor?: string | string[] }>;
}) {
  await requireInstanceAdmin();
  const { vor } = await searchParams;
  const before = typeof vor === "string" && FINDING_ID.test(vor) ? vor : null;
  const page = await listFileFindings(await headers(), {
    limit: FINDINGS_PER_PAGE,
    before,
  });
  if (page.status !== "ok") notFound();
  const overview = await getScanOverview();

  return (
    <AppPage title="Virenscan">
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Zustand</h2>
        <ScanState overview={overview} />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Funde</h2>
        {page.items.length === 0 ? (
          <p className="text-muted text-sm">Keine Funde.</p>
        ) : (
          <SettingsList label="Funde">
            {page.items.map((finding) => (
              <SettingsRow
                key={finding.id}
                icon={<Icon name="bug" className="text-negative size-4" />}
                title={`Schadsoftware: ${finding.threat}`}
                action={
                  <time
                    dateTime={finding.foundAt.toISOString()}
                    className="text-muted text-[0.8125rem]"
                  >
                    {date.format(finding.foundAt)}
                  </time>
                }
              >
                <p>
                  <span>{finding.workspace ?? "gelöschter Workspace"}</span>,
                  hochgeladen von <span>{finding.account ?? "unbekannt"}</span>
                </p>
              </SettingsRow>
            ))}
          </SettingsList>
        )}
        {(before || page.next) && (
          <nav aria-label="Seiten" className="flex flex-wrap gap-2">
            {before && (
              <Link href={ADMIN_SCAN_PATH} className={buttonClass()}>
                Zu den neuesten Funden
              </Link>
            )}
            {page.next && (
              <Link
                href={`${ADMIN_SCAN_PATH}?${new URLSearchParams({ vor: page.next })}`}
                className={buttonClass()}
              >
                Ältere Funde
              </Link>
            )}
          </nav>
        )}
      </section>
    </AppPage>
  );
}

function ScanState({ overview }: { overview: ScanOverview }) {
  if (!overview.enabled) {
    return (
      <Notice tone="error">
        Der Virenscan ist abgeschaltet. Neue Dateien werden nicht geprüft. Alle
        mit Zugriff sehen sie sofort, gekennzeichnet als ungeprüft. Ein- und
        ausschalten lässt er sich nur in der Konfiguration der Instanz mit
        VIRUS_SCAN.
      </Notice>
    );
  }
  const { scanner } = overview;
  return (
    <>
      {!scanner ? (
        <>
          <p className="text-sm">Der Virenscan ist eingeschaltet.</p>
          <Notice tone="error">
            Der Scanner antwortet nicht. Neue Dateien sehen nur die
            Hochladenden, bis die Prüfung nachgeholt ist.
          </Notice>
        </>
      ) : (
        <SettingsList label="Zustand des Virenscans">
          <SettingsRow
            icon={<Icon name="check" className="text-positive size-4" />}
            title="Eingeschaltet"
          >
            <p>Der Scanner antwortet (ClamAV {scanner.engine}).</p>
            <p>
              {scanner.signaturesFrom
                ? `Signaturen vom ${date.format(scanner.signaturesFrom)}, ${signatureAge(scanner.signaturesFrom, new Date())}.`
                : "Der Scanner hat noch keine Signaturen."}
            </p>
          </SettingsRow>
        </SettingsList>
      )}
      <p className="text-muted text-[0.8125rem]">
        Ein- und ausschalten lässt er sich nur in der Konfiguration der Instanz
        mit VIRUS_SCAN.
      </p>
    </>
  );
}
