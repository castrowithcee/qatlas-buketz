import Link from "next/link";
import type { ReactNode } from "react";
import { Avatar } from "@/app/_ui/actor";
import { fileSize } from "@/app/_ui/files/size";
import { Icon, type IconName } from "@/app/_ui/icons";
import { LinkRows } from "@/app/_ui/link-rows";
import { SystemSign } from "@/app/_ui/log/system-sign";
import { Meter } from "@/app/_ui/meter";
import { Sign } from "@/app/_ui/symbol";
import { Tiles } from "@/app/_ui/tiles";
import {
  ADMIN_ACCOUNTS_PATH,
  ADMIN_LOG_PATH,
  ADMIN_PATH,
  ADMIN_SCAN_PATH,
  ADMIN_STORAGE_PATH,
} from "@/lib/auth/routes";
import type { InstanceOverview, Services } from "@/lib/instance-overview";
import {
  FILES_AT_PROVIDER_NOTE,
  isTrouble,
  REASONS,
  SERVICE_LABELS,
  type Service,
  type ServiceStatus,
} from "@/lib/instance-overview/reasons";
import { toLocalTime } from "@/lib/tasks/local-time";
import { accountQuery, type AccountQuery } from "../konten/query";
import { toLogRow } from "../protokoll/rows";
import { CheckAgain } from "./check-again";
import type { StartLists } from "./data";
import { ReleaseNotice } from "./release-notice";
import { RunningServices } from "./running-services";

/** How many of the largest workspaces the start page names. */
const SHOWN_WORKSPACES = 4;
const UNREAD = "Die Liste ließ sich gerade nicht lesen.";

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

const number = (value: number) => value.toLocaleString("de-DE");
const count = (value: number, one: string, many: string) =>
  `${number(value)} ${value === 1 ? one : many}`;
const size = (bytes: number) => (
  <span className="whitespace-nowrap">{fileSize(bytes)}</span>
);

/** The services of the box; the last backup has its own tile. */
const SHOWN = (Object.keys(SERVICE_LABELS) as Service[]).filter(
  (service) => service !== "backup",
);

function summary(services: Services): {
  text: string;
  status: ServiceStatus;
} {
  const statuses = Object.values(services).map(({ status }) => status);
  const troubles = statuses.filter(isTrouble).length;
  const unknown = statuses.includes("unknown");
  if (troubles > 0) {
    const counted =
      troubles === 1 ? "Eine Störung" : `${number(troubles)} Störungen`;
    return {
      text: unknown ? counted : `${counted}, sonst läuft alles`,
      status: statuses.includes("error") ? "error" : "warning",
    };
  }
  return unknown
    ? { text: "Nicht alles ließ sich prüfen", status: "unknown" }
    : { text: "Alles läuft", status: "ok" };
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

/** Whether an invitation runs out until tomorrow, in words. */
function endingSoon(
  invitations: NonNullable<StartLists["invitations"]>,
  now: string,
  timeZone: string,
): string | null {
  const tomorrow = toLocalTime(
    new Date(new Date(now).getTime() + 24 * 60 * 60_000).toISOString(),
    timeZone,
  ).date;
  const ending = invitations.filter(
    ({ expired, expiresAt }) =>
      !expired &&
      toLocalTime(expiresAt.toISOString(), timeZone).date <= tomorrow,
  ).length;
  if (ending === 0) return null;
  return ending === 1
    ? "Eine läuft bis morgen ab"
    : `${number(ending)} laufen bis morgen ab`;
}

function Heading({
  title,
  href,
  way,
}: {
  title: string;
  href: string;
  way: string;
}) {
  return (
    <div className="flex min-h-11 items-center gap-2.5">
      <h2 className="flex-1 text-base font-semibold">{title}</h2>
      <Link
        href={href}
        className="text-muted hover:text-fg min-h-target flex items-center text-sm"
      >
        {way}
      </Link>
    </div>
  );
}

const note = (text: string) => <p className="text-muted text-sm">{text}</p>;

/** What needs doing in the instance and how much it carries. */
export function OverviewView({
  overview,
  lists,
  now,
  timeZone,
}: {
  overview: InstanceOverview;
  lists: StartLists;
  /** The moment of the request, in ISO. */
  now: string;
  timeZone: string;
}) {
  const { version, release, accounts, storage, services } = overview;
  const moment = (at: string) =>
    new Intl.DateTimeFormat("de-DE", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(at));

  const { text, status: overall } = summary(services);
  const troubles = (Object.keys(SERVICE_LABELS) as Service[]).filter(
    (service) => isTrouble(services[service].status),
  );
  const calm = SHOWN.filter((service) => !isTrouble(services[service].status));
  const running = calm.filter((service) => services[service].status === "ok");

  const told = (service: Service) => {
    const { reason } = services[service];
    const said: { message: string; next?: string } | null = reason
      ? REASONS[reason]
      : null;
    return said;
  };
  const scanWay = (service: Service) =>
    service === "virusScan" && (
      <Link
        href={ADMIN_SCAN_PATH}
        className="min-h-target flex items-center self-start underline"
      >
        Zum Virenscan
      </Link>
    );
  const nameOf = (service: Service) => (
    <h3 className="font-[550]">
      {SERVICE_LABELS[service]}
      <span className="sr-only">: {SIGNS[services[service].status].text}</span>
    </h3>
  );

  const { backup } = services;
  const backupValue =
    backup.status === "external"
      ? "Extern"
      : backup.finishedAt
        ? moment(backup.finishedAt)
        : backup.status === "unknown"
          ? "Unbekannt"
          : "Keine";
  const backupNotes = [
    // A trouble says it in the box above.
    !isTrouble(backup.status) && told("backup")?.message,
    backup.filesAtProvider && FILES_AT_PROVIDER_NOTE,
  ].filter(Boolean);

  const { workspaces, lockedNames, invitations, events } = lists;
  const largest = workspaces
    ?.filter(({ deletion }) => !deletion)
    .sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1))
    .slice(0, SHOWN_WORKSPACES);
  const listed = (status: AccountQuery["status"]) =>
    ADMIN_ACCOUNTS_PATH + accountQuery({ text: "", status });
  const moreLocked = accounts.locked - (lockedNames?.length ?? 0);
  const lockedDetail = lockedNames?.length
    ? lockedNames.join(", ") +
      (moreLocked > 0 ? ` und ${number(moreLocked)} weitere` : "")
    : null;
  const accountRow = (
    key: string,
    icon: IconName,
    name: string,
    value: number | string,
    href: string,
    detail?: ReactNode,
  ) => ({
    key,
    href,
    name,
    detail,
    value: typeof value === "number" ? number(value) : value,
    sign: <Icon name={icon} className="text-muted size-4" />,
  });

  return (
    <div data-wide className="@container flex max-w-[67.5rem] flex-col gap-6">
      <section
        aria-label="Zustand"
        className="border-line rounded-content overflow-hidden border"
      >
        <header className="flex items-center gap-3 px-3.5 py-3 md:px-4.5">
          <Icon
            name={overall === "ok" ? "check" : SIGNS[overall].icon}
            className={`size-5 ${SIGNS[overall].look}`}
          />
          <div className="flex min-w-0 flex-1 flex-col md:flex-row md:items-center md:gap-3">
            <h2 className="flex-1 text-lg leading-6 font-[650] text-pretty">
              {text}
            </h2>
            {services.database.checkedAt && (
              <p className="text-muted text-[0.8125rem]">
                Geprüft am{" "}
                <time dateTime={services.database.checkedAt}>
                  {moment(services.database.checkedAt)}
                </time>
              </p>
            )}
          </div>
          <CheckAgain />
        </header>
        {troubles.length > 0 && (
          <ul aria-label="Störungen">
            {troubles.map((service) => {
              const said = told(service);
              const known = details(services, service, moment);
              const sign = SIGNS[services[service].status];
              return (
                <li
                  key={service}
                  className="bg-notice-soft border-line flex gap-3 border-t px-3.5 py-3 text-sm md:px-4.5"
                >
                  <Icon
                    name={sign.icon}
                    className={`mt-0.5 size-4 ${sign.look}`}
                  />
                  <div className="flex max-w-[45rem] min-w-0 flex-1 flex-col gap-1 break-words">
                    {nameOf(service)}
                    {said && <p>{said.message}</p>}
                    {said?.next && (
                      <p>
                        <strong>Nächster Schritt:</strong> {said.next}
                      </p>
                    )}
                    {known.length > 0 && (
                      <p className="text-muted">{known.join(" · ")}</p>
                    )}
                    {scanWay(service)}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <div className="border-line border-t">
          <RunningServices
            summary={
              running.length > 0
                ? count(running.length, "Dienst läuft", "Dienste laufen")
                : "Dienste ansehen"
            }
          >
            {calm.map((service) => {
              const said = told(service);
              const known = details(services, service, moment);
              const sign = SIGNS[services[service].status];
              const usual = service === "storage" ? "Erreichbar" : "Läuft";
              return (
                <li key={service} className="flex gap-2 text-sm">
                  <Icon
                    name={sign.icon}
                    className={`mt-0.5 size-4 ${sign.look}`}
                  />
                  <div className="flex min-w-0 flex-1 flex-col break-words">
                    {nameOf(service)}
                    <div className="text-muted text-[0.8125rem]">
                      {said && <p>{said.message}</p>}
                      {(known.length > 0 || !said) && (
                        <p>{known.join(" · ") || usual}</p>
                      )}
                      {said?.next && <p>Nächster Schritt: {said.next}</p>}
                    </div>
                    {scanWay(service)}
                  </div>
                </li>
              );
            })}
          </RunningServices>
        </div>
      </section>

      <Tiles
        items={[
          {
            label: "Letzte Sicherung",
            value: backupValue,
            note: backupNotes.join(" ") || null,
            wide: true,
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
          {
            label: "Speicher",
            value: size(storage.totalBytes),
            note: (
              <>
                {storage.freeBytes === null ? (
                  "belegt"
                ) : (
                  <>belegt, {size(storage.freeBytes)} frei</>
                )}
                <Meter
                  used={storage.totalBytes}
                  free={storage.freeBytes}
                  className="mt-2"
                />
              </>
            ),
            href: ADMIN_STORAGE_PATH,
          },
        ]}
      />

      <div className="grid items-start gap-x-8 gap-y-4 @2xl:grid-cols-2">
        <section>
          <Heading
            title="Workspaces"
            href={ADMIN_PATH}
            way={workspaces ? `Alle ${number(workspaces.length)}` : "Alle"}
          />
          {!largest ? (
            note(UNREAD)
          ) : largest.length === 0 ? (
            note("Noch keine Workspaces.")
          ) : (
            <LinkRows
              label="Größte Workspaces"
              rows={largest.map((workspace) => ({
                key: workspace.id,
                href: ADMIN_PATH,
                sign: <Sign kind="workspace" id={workspace.id} />,
                name: workspace.name,
                detail: [
                  workspace.owners.length > 0 &&
                    `Owner ${workspace.owners.map(({ name }) => name).join(", ")}`,
                  count(workspace.members, "Mitglied", "Mitglieder"),
                ]
                  .filter(Boolean)
                  .join(", "),
                value:
                  workspace.bytes === null
                    ? "Wird berechnet"
                    : size(workspace.bytes),
              }))}
            />
          )}
        </section>
        <section>
          <Heading
            title="Konten"
            href={ADMIN_ACCOUNTS_PATH}
            way={`Alle ${number(accounts.total)}`}
          />
          <LinkRows
            label="Konten"
            rows={[
              accountRow(
                "active",
                "account",
                "Aktiv",
                accounts.total - accounts.locked,
                listed("aktiv"),
              ),
              accountRow(
                "guests",
                "users",
                "Davon Gäste",
                accounts.guests,
                listed("gaeste"),
              ),
              accountRow(
                "locked",
                "lock",
                "Gesperrt",
                accounts.locked,
                listed("gesperrt"),
                lockedDetail,
              ),
              accountRow(
                "invitations",
                "mail",
                "Offene Einladungen",
                invitations ? invitations.length : "Unbekannt",
                `${ADMIN_ACCOUNTS_PATH}#einladungen`,
                invitations && endingSoon(invitations, now, timeZone),
              ),
            ]}
          />
        </section>
      </div>

      <section>
        <Heading title="Zuletzt" href={ADMIN_LOG_PATH} way="Protokoll" />
        {!events ? (
          note(UNREAD)
        ) : events.length === 0 ? (
          note("Noch keine Vorgänge.")
        ) : (
          <LinkRows
            label="Zuletzt"
            rows={events.map((event) => {
              const { id, at, avatar, who, what } = toLogRow(event);
              return {
                key: id,
                href: ADMIN_LOG_PATH,
                sign:
                  avatar.kind === "system" ? (
                    <SystemSign />
                  ) : (
                    <Avatar name={avatar.name} id={avatar.id} />
                  ),
                name: (
                  <span className="font-normal">
                    <b className="font-semibold">{who}</b> {what}
                  </span>
                ),
                detail: <time dateTime={at}>{moment(at)}</time>,
              };
            })}
          />
        )}
      </section>
    </div>
  );
}
