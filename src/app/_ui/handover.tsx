"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  basePath,
  projectPath,
  workspacePersonalPath,
} from "@/lib/auth/routes";
import type { HandoverKind } from "@/lib/places/handover";
import { Button } from "./button";
import { Select } from "./choice";
import { EndingSharesNote } from "./ending-shares";
import { leavePlace } from "./follow-changes";
import { Field, Notice } from "./form";
import { FormSheet } from "./form-sheet";
import { groupCircle } from "./group-circle";
import {
  findManagerAction,
  handOverPlacesAction,
  handoverSetupAction,
  previewPlacesHandoverAction,
  type BasesPreview,
  type HandoverSetup,
  type PlacesPreview,
  type ProjectsPreview,
  type Refused,
} from "./handover-actions";
import { Menu } from "./menu";
import { HistoryReaders, LosingReaders, ReaderList } from "./new-readers";
import { offerUndo } from "./undo";

/**
 * Handing over own projects and bases to the team: the fields, the preview and the step, for the dialog
 * of a single one and for the page that takes several.
 */

export type HandedPlace = { id: string; name: string; version: number };

const WORDS = {
  project: {
    path: projectPath,
    many: "Projekte",
    groupRole: "Rolle der Gruppe im Projekt",
    creator:
      "Verwalten muss jemand, der Projekte anlegen darf, und du siehst das Projekt danach nur noch über die Gruppe.",
    moving:
      "Das Projekt zieht mit allen Aufgaben, Seiten und Dateien aus deinem Bereich ins Team.",
    noWayBack: "Ein Projekt kommt nicht in deinen Bereich zurück.",
    losing:
      "Du selbst verlierst dadurch bei mindestens einem Projekt den Zugriff.",
  },
  base: {
    path: basePath,
    many: "Bases",
    groupRole: "Rolle der Gruppe in der Base",
    creator:
      "Verwalten muss jemand, der Bases anlegen darf, und du siehst die Base danach nur noch über die Gruppe.",
    moving:
      "Die Base zieht mit allen Tabellen, Einträgen und Dateien aus deinem Bereich ins Team.",
    noWayBack: "Eine Base kommt nicht in deinen Bereich zurück.",
    losing:
      "Du selbst verlierst dadurch bei mindestens einer Base den Zugriff.",
  },
} as const;

const NO_ANSWER: Refused = {
  status: "refused",
  message:
    "Der Server hat nicht geantwortet. Prüfe die Verbindung und deine Anmeldung und versuche es erneut.",
};

type Manager = { id: string; name: string; email: string; external?: boolean };

export function usePlaceHandover(
  workspaceId: string,
  kind: HandoverKind,
  places: HandedPlace[],
) {
  const router = useRouter();
  const pathname = usePathname();
  const [setup, setSetup] = useState<HandoverSetup | null>();
  const [managers, setManagers] = useState<Manager[]>([]);
  const [groupId, setGroupId] = useState("");
  const [roleId, setRoleId] = useState("");
  const [shown, setShown] = useState<(PlacesPreview & { of: string }) | null>(
    null,
  );
  const [refusal, setRefusal] = useState<Refused>();
  useEffect(() => {
    let current = true;
    void handoverSetupAction(workspaceId, kind)
      .catch(() => null)
      .then((found) => {
        if (!current) return;
        setSetup(found);
        if (!found) return;
        setRoleId(found.roles[0]?.id ?? "");
        if (found.me.mayCreate) setManagers([found.me]);
      });
    return () => {
      current = false;
    };
  }, [workspaceId, kind]);

  const choice = {
    managerIds: managers.map(({ id }) => id),
    groupId,
    roleId: groupId ? roleId : "",
  };
  const of = JSON.stringify([places.map(({ id }) => id), choice]);
  // An answer may come after something else was chosen.
  const preview = shown?.of === of ? shown : null;

  /** Shows the preview first and hands over once it is confirmed. True when it is done. */
  async function send(): Promise<boolean> {
    setRefusal(undefined);
    const ids = places.map(({ id }) => id);
    if (!preview) {
      const answer = await previewPlacesHandoverAction(
        workspaceId,
        kind,
        ids,
        choice,
      ).catch(() => NO_ANSWER);
      if (answer.status === "preview") setShown({ ...answer, of });
      else setRefusal(answer);
      return false;
    }
    const leaving = ids.map(leavePlace);
    const answer = await handOverPlacesAction(
      workspaceId,
      kind,
      places.map(({ id, version }) => ({ id, version })),
      choice,
      preview.seen,
    ).catch(() => NO_ANSWER);
    if (answer.status !== "done") {
      for (const end of leaving) end(false);
      if (answer.status === "preview") setShown({ ...answer, of });
      else {
        setShown(null);
        setRefusal(answer);
      }
      return false;
    }
    const { path, many } = WORDS[kind];
    answer.places.forEach((place, i) => leaving[i]?.(!place.visible));
    offerUndo({
      text:
        answer.places.length === 1
          ? `„${answer.places[0]!.name}“ gehört jetzt dem Team.`
          : `${answer.places.length} ${many} gehören jetzt dem Team.`,
    });
    setShown(null);
    if (answer.places.some(({ visible }) => !visible)) {
      if (ids.some((id) => pathname.startsWith(path(workspaceId, id)))) {
        router.replace(workspacePersonalPath(workspaceId));
      }
      router.refresh();
    }
    return true;
  }

  return {
    workspaceId,
    kind,
    setup,
    managers,
    setManagers,
    groupId,
    setGroupId,
    roleId,
    setRoleId,
    preview,
    refusal,
    send,
  };
}

export type PlaceHandover = ReturnType<typeof usePlaceHandover>;

/** Why nothing happened, with the names of the pages or places that stood in the way. */
export function RefusalNote({
  refusal,
  names,
}: {
  refusal: Refused;
  names: { id: string; name: string }[];
}) {
  return (
    <Notice tone="error">
      {refusal.message}
      {refusal.items && (
        <ul className="list-disc pl-5 wrap-anywhere">
          {refusal.items.map((item) => (
            <li key={item.id}>
              „{names.find(({ id }) => id === item.id)?.name ?? item.id}“:{" "}
              {item.message}
            </li>
          ))}
        </ul>
      )}
    </Notice>
  );
}

export function HandoverFields({ handover }: { handover: PlaceHandover }) {
  const { setup, managers, setManagers, groupId, roleId } = handover;
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (setup === undefined) return <p role="status">Wird geladen…</p>;
  if (setup === null) {
    return <Notice tone="error">{NO_ANSWER.message}</Notice>;
  }

  async function add() {
    if (busy || !email.trim()) return;
    setBusy(true);
    const found = await findManagerAction(
      handover.workspaceId,
      handover.kind,
      email,
    ).catch(() => ({ error: NO_ANSWER.message }));
    setBusy(false);
    if ("error" in found) return setError(found.error);
    const { accountId: id, ...candidate } = found.candidate;
    setError(undefined);
    setEmail("");
    setManagers((all) => [
      ...all.filter((one) => one.id !== id),
      { id, ...candidate },
    ]);
  }

  return (
    <>
      {setup.groups.length > 0 && (
        <>
          <Select
            label="Verantwortliche Gruppe (optional)"
            value={groupId}
            onChange={(event) => handover.setGroupId(event.target.value)}
            options={setup.groups.map((group) => ({
              id: group.id,
              name: groupCircle(group),
            }))}
            empty="Keine"
          />
          {groupId && (
            <Select
              label={WORDS[handover.kind].groupRole}
              value={roleId}
              onChange={(event) => handover.setRoleId(event.target.value)}
              options={setup.roles}
            />
          )}
        </>
      )}
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-1">Verwalter</legend>
        {!setup.me.mayCreate && <p>{WORDS[handover.kind].creator}</p>}
        {managers.length > 0 && (
          <ul aria-label="Gewählte Verwalter" className="flex flex-col">
            {managers.map((manager) => (
              <li
                key={manager.id}
                className="min-h-target flex items-center gap-2"
              >
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {manager.name} ({manager.email})
                  {manager.external && <strong> Extern</strong>}
                </span>
                <Button
                  look="quiet"
                  icon="close"
                  label={`${manager.name} entfernen`}
                  onClick={() =>
                    setManagers((all) =>
                      all.filter(({ id }) => id !== manager.id),
                    )
                  }
                />
              </li>
            ))}
          </ul>
        )}
        <Field
          label="Weitere per E-Mail-Adresse"
          type="email"
          autoComplete="off"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            // Adds, and does not send the form around.
            event.preventDefault();
            void add();
          }}
        />
        <Button onClick={() => void add()} aria-busy={busy}>
          Verwalter hinzufügen
        </Button>
        {error && <Notice tone="error">{error}</Notice>}
      </fieldset>
    </>
  );
}

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** What goes along with projects, and what happens to their tasks. */
function ProjectsMoving({ projects }: Pick<ProjectsPreview, "projects">) {
  return projects.map((project) => (
    <p key={project.id} className="wrap-anywhere">
      Mit „{project.name}“ ziehen {count(project.tasks, "Aufgabe", "Aufgaben")},{" "}
      {count(project.pages, "Seite", "Seiten")},{" "}
      {count(project.files, "Datei", "Dateien")} und{" "}
      {count(project.boards, "Board", "Boards")} um.
    </p>
  ));
}

function TasksNote({ tasks }: Pick<ProjectsPreview, "tasks">) {
  return (
    <>
      {(tasks.leaving.length > 0 || tasks.leavingHidden > 0) && (
        <>
          <p>Diese Aufgaben verlassen das Projekt und bleiben beim Team:</p>
          <ul
            aria-label="Verlassen das Projekt"
            className="list-disc pl-5 wrap-anywhere"
          >
            {tasks.leaving.map(({ id, title }) => (
              <li key={id}>{title}</li>
            ))}
            {tasks.leavingHidden > 0 && (
              <li>{tasks.leavingHidden} weitere, die du nicht siehst</li>
            )}
          </ul>
        </>
      )}
      {tasks.newReaders.length > 0 && (
        <ReaderList
          intro="Diese Personen sehen dadurch erstmals Aufgaben, die das Team auch hat:"
          label="Sehen Aufgaben erstmals"
          readers={tasks.newReaders}
        />
      )}
      {tasks.losingReaders.length > 0 && (
        <ReaderList
          intro="Diese Personen verlieren den Zugriff auf gemeinsame Aufgaben:"
          label="Verlieren Aufgaben"
          readers={tasks.losingReaders}
        />
      )}
      {tasks.releasesAssignee && (
        <p>
          Wer eine Aufgabe danach nicht mehr bearbeiten darf, wird dort als
          zuständig ausgetragen.
        </p>
      )}
    </>
  );
}

/** What goes along with bases. */
function BasesMoving({ bases }: Pick<BasesPreview, "bases">) {
  return bases.map((base) => (
    <p key={base.id} className="wrap-anywhere">
      Mit „{base.name}“ ziehen {count(base.tables, "Tabelle", "Tabellen")},{" "}
      {count(base.entries, "Eintrag", "Einträge")} und{" "}
      {count(base.files, "Datei", "Dateien")} um.
    </p>
  ));
}

function EndingAppAccessNote({
  endingAppAccess: total,
}: Pick<BasesPreview, "endingAppAccess">) {
  if (total === 0) return null;
  return (
    <p>
      {total === 1
        ? "1 Zugang zu einer App endet dadurch."
        : `${total} Zugänge zu Apps enden dadurch.`}
    </p>
  );
}

/** What leads from the bases into something that stays personal. */
function StaysPrivateNote({
  bases,
  staysPrivate: { fields, links, files },
}: Pick<BasesPreview, "bases" | "staysPrivate">) {
  if (fields.length + links + files === 0) return null;
  const parts = [
    ...(links > 0 ? [count(links, "Verknüpfung", "Verknüpfungen")] : []),
    ...(files > 0 ? [count(files, "Datei", "Dateien")] : []),
  ];
  return (
    <>
      {fields.length > 0 && (
        <>
          <p>Diese Felder führen zu Inhalten, die persönlich bleiben:</p>
          <ul
            aria-label="Führen zu Persönlichem"
            className="list-disc pl-5 wrap-anywhere"
          >
            {fields.map(({ id, name, baseId, tableName }) => (
              <li key={id}>
                {name} (
                {bases.length > 1 &&
                  `Base ${bases.find((base) => base.id === baseId)?.name}, `}
                Tabelle {tableName})
              </li>
            ))}
          </ul>
        </>
      )}
      <p>
        {parts.length > 0 &&
          `Bei Einträgen ${links + files === 1 ? "führt" : "führen"} ${parts.join(" und ")} dorthin. `}
        Wer keinen Zugriff auf diese Inhalte hat, liest dort „Keine
        Berechtigung“.
      </p>
    </>
  );
}

export function HandoverPreviewNote({ preview }: { preview: PlacesPreview }) {
  const { newReaders, losingReaders } = preview;
  const [kind, moved] =
    "bases" in preview
      ? (["base", preview.bases.length] as const)
      : (["project", preview.projects.length] as const);
  return (
    <section
      aria-label="Vorschau"
      className="border-line rounded-box flex flex-col gap-2 border p-3 text-sm"
    >
      {preview.message && <Notice tone="error">{preview.message}</Notice>}
      {"bases" in preview ? (
        <BasesMoving {...preview} />
      ) : (
        <ProjectsMoving {...preview} />
      )}
      {newReaders.length === 0 ? (
        <p>Niemand bekommt dadurch neu Zugriff.</p>
      ) : (
        <ReaderList
          intro="Diese Personen bekommen dadurch Zugriff:"
          label="Bekommen Zugriff"
          readers={newReaders}
        />
      )}
      <LosingReaders readers={losingReaders} />
      <HistoryReaders
        readers={preview.newHistoryReaders}
        what={kind === "base" ? "Frühere Versionen der Dateien" : undefined}
      />
      {"bases" in preview ? (
        <>
          <EndingAppAccessNote {...preview} />
          <StaysPrivateNote {...preview} />
        </>
      ) : (
        <>
          <EndingSharesNote {...preview.endingShares} />
          <TasksNote {...preview} />
        </>
      )}
      <p>
        <strong>Die Übergabe ist endgültig.</strong> {WORDS[kind].noWayBack}
      </p>
      <p>
        {preview.losesOwnAccess
          ? moved === 1
            ? "Du selbst verlierst dadurch den Zugriff."
            : WORDS[kind].losing
          : "Du selbst behältst den Zugriff."}
      </p>
    </section>
  );
}

export function HandoverSheet({
  workspaceId,
  kind,
  place,
  onClose,
}: {
  workspaceId: string;
  kind: HandoverKind;
  place: HandedPlace;
  onClose: () => void;
}) {
  const handover = usePlaceHandover(workspaceId, kind, [place]);
  const { setup, preview, refusal } = handover;
  return (
    <FormSheet
      title={`„${place.name}“ ans Team übergeben`}
      submit={setup ? (preview ? "Übergeben" : "Weiter") : null}
      error={undefined}
      onClose={onClose}
      onSend={async () => {
        if (await handover.send()) onClose();
      }}
    >
      <p>{WORDS[kind].moving}</p>
      {refusal && <RefusalNote refusal={refusal} names={[place]} />}
      <HandoverFields handover={handover} />
      <div aria-live="polite">
        {preview && <HandoverPreviewNote preview={preview} />}
      </div>
    </FormSheet>
  );
}

/** Its place in the menu of an own project or base. */
export const HANDOVER = {
  id: "handover",
  label: "Ans Team übergeben",
  icon: "users",
} as const;

const Ask = createContext<(place: HandedPlace) => void>(() => {});

/** Holds the dialog outside of the rows, which go with their places. */
export function HandoverHost({
  workspaceId,
  kind,
  children,
}: {
  workspaceId: string;
  kind: HandoverKind;
  children: ReactNode;
}) {
  const [asked, setAsked] = useState<HandedPlace | null>(null);
  return (
    <Ask value={setAsked}>
      {children}
      {asked && (
        <HandoverSheet
          workspaceId={workspaceId}
          kind={kind}
          place={asked}
          onClose={() => setAsked(null)}
        />
      )}
    </Ask>
  );
}

export function HandoverMenu({
  kind,
  place,
}: {
  kind: HandoverKind;
  place: HandedPlace;
}) {
  const ask = useContext(Ask);
  return (
    <Menu
      label={`Aktionen für ${kind === "base" ? "Base" : "Projekt"} ${place.name}`}
      look="quiet"
      items={[HANDOVER]}
      onSelect={() => ask(place)}
    />
  );
}
