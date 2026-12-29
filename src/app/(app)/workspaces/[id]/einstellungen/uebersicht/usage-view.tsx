import type { ReactNode } from "react";
import { DataTable, nameLook, RowName } from "@/app/_ui/data-table";
import { EmptyState } from "@/app/_ui/empty-state";
import { fileSize } from "@/app/_ui/files/size";
import { Meter } from "@/app/_ui/meter";
import { Disclosure } from "@/app/_ui/section";
import { Sign } from "@/app/_ui/symbol";
import { Tiles } from "@/app/_ui/tiles";
import { basePath, projectPath, teamspacePath } from "@/lib/auth/routes";
import type { ExternalAccess } from "@/lib/workspaces/external-access";
import type { WorkspaceUsage } from "@/lib/workspaces/usage";
import { ExternalAccessSection } from "./external-access-section";

/** How many of the largest places show without opening the rest. */
const SHOWN_PLACES = 10;
const PLACE_PATHS = {
  project: projectPath,
  teamspace: teamspacePath,
  base: basePath,
};
/** The same for none and for too few, so that it tells nothing about them. */
const TOO_FEW = "Zu wenige Personen für eine Angabe";

type Place = WorkspaceUsage["storage"]["places"][number];
type Sum = { id: string; name: string; size: string; note: string };

const about = (value: number | null, unit = "") =>
  value === null ? TOO_FEW : `rund ${value.toLocaleString("de-DE")}${unit}`;

/** Holdings, access from outside, storage and usage; `usage` is null before the first calculation. */
export function UsageView({
  workspaceId,
  usage,
  external,
  timeZone,
  recent,
}: {
  workspaceId: string;
  usage: WorkspaceUsage | null;
  external: ExternalAccess;
  timeZone: string;
  /** The youngest lines of the audit log, for whoever may read it. */
  recent?: ReactNode;
}) {
  // Two columns, a lone section takes both.
  const columns = (
    <div className="@container">
      <div className="grid items-start gap-x-8 gap-y-6 @2xl:grid-cols-2 [&>:only-child]:col-span-full">
        {recent}
        <ExternalAccessSection workspaceId={workspaceId} access={external} />
      </div>
    </div>
  );
  if (!usage) {
    return (
      <>
        <EmptyState title="Noch keine Zahlen">
          Sie werden gerade berechnet und erscheinen in wenigen Minuten.
        </EmptyState>
        {columns}
      </>
    );
  }
  const { counts, storage, activity } = usage;
  const number = (value: number) => value.toLocaleString("de-DE");
  const moment = (at: string) =>
    new Intl.DateTimeFormat("de-DE", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(at));
  // The days of the activity are days in UTC.
  const day = (date: string) =>
    new Intl.DateTimeFormat("de-DE", {
      dateStyle: "medium",
      timeZone: "UTC",
    }).format(new Date(date));

  const places = (label: string, rows: Place[]) => (
    <DataTable
      label={label}
      head={{ title: "Ort" }}
      rows={rows}
      name={(place) => place.name}
      icon={(place) => <Sign kind={place.kind} id={place.id} />}
      href={(place) => PLACE_PATHS[place.kind](workspaceId, place.id)}
      columns={[
        {
          key: "size",
          title: "Größe",
          keep: true,
          render: (place) => (
            <span className="whitespace-nowrap">{fileSize(place.bytes)}</span>
          ),
        },
      ]}
    />
  );
  const rest = storage.places.slice(SHOWN_PLACES);
  const sums: Sum[] = [
    ...(storage.hiddenPlacesBytes > 0
      ? [
          {
            id: "hidden",
            name: "Weitere Orte ohne deinen Zugang",
            size: fileSize(storage.hiddenPlacesBytes),
            note: "Projekte, Teamspaces und Bases, auf die du keinen Zugriff hast, als eine Summe.",
          },
        ]
      : []),
    ...(storage.chatBytes > 0
      ? [
          {
            id: "chat",
            name: "Chat",
            size: fileSize(storage.chatBytes),
            note: "Dateien in Nachrichten aller Channels, als eine Summe.",
          },
        ]
      : []),
    {
      id: "trash",
      name: "Papierkorb",
      size: fileSize(storage.trashBytes),
      note: "Gelöschte Dateien und Orte, die noch nicht endgültig entfernt sind.",
    },
    {
      id: "personal",
      name: "Persönliche Bereiche",
      size:
        storage.personalBytes === null
          ? "Keine Angabe"
          : `rund ${fileSize(storage.personalBytes)}`,
      note:
        storage.personalBytes === null
          ? "Eine gerundete Summe steht hier nur, wenn mindestens drei Personen dort Dateien haben. Ohne sie zählen diese Dateien auch nicht zur Gesamtsumme."
          : "Dateien und Papierkorb aller persönlichen Bereiche, auf 100 MB gerundet und wöchentlich berechnet.",
    },
    ...(storage.otherBytes > 0
      ? [
          {
            id: "other",
            name: "Übriges",
            size: fileSize(storage.otherBytes),
            note: "Dateien des Workspace, die zu keinem Ort gehören, etwa das Bild seines Symbols.",
          },
        ]
      : []),
  ];

  return (
    <>
      <Tiles
        items={[
          {
            label: "Mitglieder",
            value: number(counts.members + counts.guests),
            note: `davon ${number(counts.guests)} ${counts.guests === 1 ? "Gast" : "Gäste"}`,
          },
          {
            label: "Projekte",
            value: number(counts.projects),
            note: `${number(counts.archivedProjects)} archiviert`,
          },
          {
            label: "Seiten in Teamspaces",
            value: number(counts.pages),
            note: "ohne Papierkorb",
          },
          {
            label: "Agenten",
            value:
              activity.agents === null
                ? "Keine Angabe"
                : about(activity.agents),
            note:
              activity.agents === null
                ? "Zu wenige Personen"
                : "mit gültigem Zugang",
          },
        ]}
      />
      <p className="text-muted text-sm">
        Bestand und Speicher berechnet am{" "}
        <time dateTime={usage.calculatedAt}>{moment(usage.calculatedAt)}</time>
      </p>

      {columns}

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Speicher</h2>
        <p className="text-muted text-sm">
          {storage.limitBytes === null
            ? `${fileSize(storage.totalBytes)} belegt`
            : `${fileSize(storage.totalBytes)} von ${fileSize(storage.limitBytes)} belegt`}
        </p>
        {storage.limitBytes !== null && (
          <Meter
            used={storage.totalBytes}
            free={Math.max(storage.limitBytes - storage.totalBytes, 0)}
            className="max-w-[35rem]"
          />
        )}
        {storage.places.length > 0 &&
          places("Speicher je Ort", storage.places.slice(0, SHOWN_PLACES))}
        {rest.length > 0 && (
          <Disclosure
            summary={`${number(rest.length)} ${rest.length === 1 ? "weiterer Ort" : "weitere Orte"}`}
          >
            {places("Speicher weiterer Orte", rest)}
          </Disclosure>
        )}
        <DataTable
          label="Speicher außerhalb der genannten Orte"
          head={{ title: "Außerdem" }}
          rows={sums}
          name={(sum) => sum.name}
          renderName={(sum) => (
            <span className={`${nameLook} py-1.5`}>
              <RowName>
                {sum.name}
                <span className="text-muted block text-[0.8125rem] font-normal">
                  {sum.note}
                </span>
              </RowName>
            </span>
          )}
          columns={[
            {
              key: "size",
              title: "Größe",
              keep: true,
              render: (sum) => (
                <span className="whitespace-nowrap">{sum.size}</span>
              ),
            },
          ]}
        />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">
          Nutzung in den letzten 30 Tagen
        </h2>
        <p className="text-muted text-sm">
          Vom {day(activity.from)} bis {day(activity.to)}, berechnet am{" "}
          <time dateTime={activity.calculatedAt}>
            {moment(activity.calculatedAt)}
          </time>
        </p>
        <DataTable
          label="Nutzung"
          head={{ title: "Kennzahl" }}
          rows={[
            {
              id: "members",
              name: "Aktive Mitglieder",
              value: about(activity.activeMembers),
            },
            {
              id: "tasks",
              name: "Erledigte Aufgaben",
              value: about(activity.completedTasks),
            },
            {
              id: "pages",
              name: "Bearbeitete Seiten",
              value: about(activity.editedPages),
            },
            {
              id: "agents",
              name: "Anteil der Agenten an den Änderungen",
              value: about(activity.agentShare, " %"),
            },
          ]}
          name={(row) => row.name}
          columns={[
            {
              key: "value",
              title: "Wert",
              keep: true,
              render: (row) => row.value,
            },
          ]}
        />
        <p className="text-muted text-sm">
          Die Zahlen sind gerundet, werden wöchentlich berechnet und erscheinen
          nur, wenn mindestens drei Personen dahinterstehen. Sie dienen nicht
          der Kontrolle Einzelner. Gezählt wird die Arbeit an Aufgaben, Seiten
          und Bases, nicht an Boards und Dateien.
        </p>
      </section>
    </>
  );
}
