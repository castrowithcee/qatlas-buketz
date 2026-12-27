import Link from "next/link";
import { DataTable } from "@/app/_ui/data-table";
import { fileSize } from "@/app/_ui/files/size";
import { Icon, type IconName } from "@/app/_ui/icons";
import { Disclosure } from "@/app/_ui/section";
import { Sign } from "@/app/_ui/symbol";
import { Tiles } from "@/app/_ui/tiles";
import { ADMIN_SCAN_PATH } from "@/lib/auth/routes";
import type { InstanceOverview, Services } from "@/lib/instance-overview";
import {
  FILES_AT_PROVIDER_NOTE,
  REASONS,
  SERVICE_LABELS,
  STORAGE_NOTE,
  type Service,
  type ServiceStatus,
} from "@/lib/instance-overview/reasons";
import { ReleaseNotice } from "./release-notice";

/** How many of the largest workspaces show without opening the rest. */
const SHOWN_WORKSPACES = 10;
const CALCULATING = "Wird berechnet";

const SIGNS: Record<
  ServiceStatus,
  { text: string; icon: IconName; look: string }
> = {
  ok: { text: "In Ordnung", icon: "check", look: "text-positive" },
  off: { text: "Abgeschaltet", icon: "minus", look: "text-muted" },
  external: { text: "Extern", icon: "forward", look: "text-muted" },
  warning: { text: "Warnung", icon: "warning", look: "text-notice" },
  error: { text: "Störung", icon: "close", look: "text-negative" },
  unknown: { text: "Unbekannt", icon: "info", look: "text-muted" },
};

type Workspace = InstanceOverview["storage"]["workspaces"][number];

const number = (value: number) => value.toLocaleString("de-DE");
const count = (value: number, one: string, many: string) =>
  `${number(value)} ${value === 1 ? one : many}`;
const size = (bytes: number) => (
  <span className="whitespace-nowrap">{fileSize(bytes)}</span>
);

function summary(services: Services): string {
  const statuses = Object.values(services).map(({ status }) => status);
  const troubles = statuses.filter(
    (status) => status === "warning" || status === "error",
  ).length;
  if (troubles > 0) return count(troubles, "Störung", "Störungen");
  return statuses.includes("unknown")
    ? "Nicht alles ließ sich prüfen"
    : "Alles läuft";
}

/** What is known about a service beside its message. */
function details(
  services: Services,
  service: Service,
  moment: (at: string) => string,
): string[] {
  const { database, virusScan, mail, jobs, push, backup } = services;
  const lines: (string | false)[] = [];
  if (service === "database" && database.responseMs !== null) {
    lines.push(`Antwortet in ${number(database.responseMs)} ms`);
  }
  if (service === "virusScan" && virusScan.signaturesFrom) {
    lines.push(`Signaturen vom ${moment(virusScan.signaturesFrom)}`);
  }
  if (service === "mail") {
    lines.push(
      !!mail.waiting &&
        count(mail.waiting, "Nachricht wartet", "Nachrichten warten"),
      !!mail.failed &&
        count(
          mail.failed,
          "Nachricht nicht verschickt",
          "Nachrichten nicht verschickt",
        ),
    );
  }
  if (service === "jobs") {
    const minutes = Math.floor((jobs.oldestDueSeconds ?? 0) / 60);
    lines.push(
      !!jobs.failed &&
        count(jobs.failed, "gescheiterte Aufgabe", "gescheiterte Aufgaben"),
      minutes > 0 &&
        `Älteste Aufgabe wartet seit ${count(minutes, "Minute", "Minuten")}`,
    );
  }
  if (service === "push" && push.failed) {
    lines.push(
      count(
        push.failed,
        "Hinweis nicht angekommen",
        "Hinweise nicht angekommen",
      ),
    );
  }
  if (service === "backup" && backup.finishedAt) {
    lines.push(`Gesichert am ${moment(backup.finishedAt)}`);
  }
  return lines.filter((line) => line !== false);
}

/** What runs, what waits and how much is stored in the instance. */
export function OverviewView({
  overview,
  timeZone,
}: {
  overview: InstanceOverview;
  timeZone: string;
}) {
  const { version, release, accounts, storage, services } = overview;
  const moment = (at: string) =>
    new Intl.DateTimeFormat("de-DE", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(at));

  const workspaces = (label: string, rows: Workspace[]) => (
    <DataTable
      label={label}
      head={{ title: "Workspace" }}
      rows={rows}
      name={(workspace) => workspace.name}
      icon={(workspace) => <Sign kind="workspace" id={workspace.id} />}
      columns={[
        {
          key: "size",
          title: "Größe",
          keep: true,
          render: ({ bytes }) => (
            <span className="whitespace-nowrap">
              {bytes === null ? CALCULATING : fileSize(bytes)}
            </span>
          ),
        },
      ]}
    />
  );
  const rest = storage.workspaces.slice(SHOWN_WORKSPACES);

  return (
    <>
      <Tiles
        items={[
          {
            label: "Workspaces",
            value: number(storage.workspaces.length),
            note: "in dieser Instanz",
          },
          {
            label: "Konten",
            value: number(accounts.total),
            note: `${number(accounts.locked)} gesperrt, ${count(accounts.guests, "Gast", "Gäste")}`,
          },
          {
            label: "Dateien",
            value: size(storage.totalBytes),
            note:
              storage.freeBytes === null ? (
                "belegt"
              ) : (
                <>{size(storage.freeBytes)} frei</>
              ),
          },
          {
            label: "Version",
            value: version,
            note: release ? (
              <ReleaseNotice release={release} />
            ) : (
              "läuft gerade"
            ),
          },
        ]}
      />

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Zustand</h2>
        <p className="text-sm">
          <strong>{summary(services)}</strong>
          {services.database.checkedAt && (
            <span className="text-muted">
              {" "}
              · Geprüft am{" "}
              <time dateTime={services.database.checkedAt}>
                {moment(services.database.checkedAt)}
              </time>
            </span>
          )}
        </p>
        <ul aria-label="Zustand der Dienste" className="flex flex-col">
          {(Object.keys(SERVICE_LABELS) as Service[]).map((service) => {
            const { status, reason } = services[service];
            const told: { message: string; next?: string } | null = reason
              ? REASONS[reason]
              : null;
            const known = details(services, service, moment);
            const sign = SIGNS[status];
            const usual = service === "storage" ? "Erreichbar" : "Läuft";
            return (
              <li
                key={service}
                className="border-line flex gap-3 border-b py-3 text-sm last:border-b-0"
              >
                <Icon
                  name={sign.icon}
                  className={`mt-0.5 size-4 ${sign.look}`}
                />
                <div className="flex min-w-0 flex-1 flex-col gap-1 break-words">
                  <h3 className="font-[550]">
                    {SERVICE_LABELS[service]}
                    <span className="sr-only">: {sign.text}</span>
                  </h3>
                  {told && <p>{told.message}</p>}
                  {(known.length > 0 || !told) && (
                    <p className="text-muted">{known.join(" · ") || usual}</p>
                  )}
                  {told?.next && (
                    <p className="bg-raise rounded-box p-2">
                      <strong>Nächster Schritt:</strong> {told.next}
                    </p>
                  )}
                  {service === "backup" && services.backup.filesAtProvider && (
                    <p>{FILES_AT_PROVIDER_NOTE}</p>
                  )}
                  {service === "virusScan" && (
                    <Link
                      href={ADMIN_SCAN_PATH}
                      className="min-h-target flex items-center self-start underline"
                    >
                      Zum Virenscan
                    </Link>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Speicher</h2>
        <p className="text-muted text-sm">
          {size(storage.totalBytes)} belegt.{" "}
          {storage.calculatedAt ? (
            <>
              Berechnet am{" "}
              <time dateTime={storage.calculatedAt}>
                {moment(storage.calculatedAt)}
              </time>
              .
            </>
          ) : (
            `${CALCULATING}.`
          )}
        </p>
        {storage.workspaces.length > 0 &&
          workspaces(
            "Speicher je Workspace",
            storage.workspaces.slice(0, SHOWN_WORKSPACES),
          )}
        {rest.length > 0 && (
          <Disclosure
            summary={count(
              rest.length,
              "weiterer Workspace",
              "weitere Workspaces",
            )}
          >
            {workspaces("Speicher weiterer Workspaces", rest)}
          </Disclosure>
        )}
        <DataTable
          label="Speicher außerhalb der Workspaces"
          head={{ title: "Außerdem" }}
          rows={[{ id: "previews", name: "Bilder der Link-Vorschauen" }]}
          name={(row) => row.name}
          columns={[
            {
              key: "size",
              title: "Größe",
              keep: true,
              render: () => size(storage.previewBytes),
            },
          ]}
        />
        <p className="text-muted text-sm">{STORAGE_NOTE}</p>
      </section>
    </>
  );
}
