"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { projectPath, workspacePersonalPath } from "@/lib/auth/routes";
import { Button } from "./button";
import { Select } from "./choice";
import { EndingSharesNote } from "./ending-shares";
import { leavePlace } from "./follow-changes";
import { Field, Notice } from "./form";
import { FormSheet } from "./form-sheet";
import { groupCircle } from "./group-circle";
import {
  findManagerAction,
  handOverProjectsAction,
  handoverSetupAction,
  previewProjectsHandoverAction,
  type HandoverSetup,
  type ProjectsPreview,
  type Refused,
} from "./handover-actions";
import { Menu } from "./menu";
import { HistoryReaders, LosingReaders, ReaderList } from "./new-readers";
import { offerUndo } from "./undo";

/**
 * Handing over own projects to the team: the fields, the preview and the step, for the dialog of one
 * project and for the page that takes several.
 */

export type HandedProject = { id: string; name: string; version: number };

const NO_ANSWER: Refused = {
  status: "refused",
  message:
    "Der Server hat nicht geantwortet. Prüfe die Verbindung und deine Anmeldung und versuche es erneut.",
};

type Manager = { id: string; name: string; email: string; external?: boolean };

export function useProjectHandover(
  workspaceId: string,
  projects: HandedProject[],
) {
  const router = useRouter();
  const pathname = usePathname();
  const [setup, setSetup] = useState<HandoverSetup | null>();
  const [managers, setManagers] = useState<Manager[]>([]);
  const [groupId, setGroupId] = useState("");
  const [roleId, setRoleId] = useState("");
  const [shown, setShown] = useState<(ProjectsPreview & { of: string }) | null>(
    null,
  );
  const [refusal, setRefusal] = useState<Refused>();
  useEffect(() => {
    let current = true;
    void handoverSetupAction(workspaceId)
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
  }, [workspaceId]);

  const choice = {
    managerIds: managers.map(({ id }) => id),
    groupId,
    roleId: groupId ? roleId : "",
  };
  const of = JSON.stringify([projects.map(({ id }) => id), choice]);
  // An answer may come after something else was chosen.
  const preview = shown?.of === of ? shown : null;

  /** Shows the preview first and hands over once it is confirmed. True when it is done. */
  async function send(): Promise<boolean> {
    setRefusal(undefined);
    const ids = projects.map(({ id }) => id);
    if (!preview) {
      const answer = await previewProjectsHandoverAction(
        workspaceId,
        ids,
        choice,
      ).catch(() => NO_ANSWER);
      if (answer.status === "preview") setShown({ ...answer, of });
      else setRefusal(answer);
      return false;
    }
    const leaving = ids.map(leavePlace);
    const answer = await handOverProjectsAction(
      workspaceId,
      projects.map(({ id, version }) => ({ id, version })),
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
    answer.projects.forEach((project, i) => leaving[i]?.(!project.visible));
    offerUndo({
      text:
        answer.projects.length === 1
          ? `„${answer.projects[0]!.name}“ gehört jetzt dem Team.`
          : `${answer.projects.length} Projekte gehören jetzt dem Team.`,
    });
    setShown(null);
    if (answer.projects.some(({ visible }) => !visible)) {
      if (ids.some((id) => pathname.startsWith(projectPath(workspaceId, id)))) {
        router.replace(workspacePersonalPath(workspaceId));
      }
      router.refresh();
    }
    return true;
  }

  return {
    workspaceId,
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

export type ProjectHandover = ReturnType<typeof useProjectHandover>;

/** Why nothing happened, with the names of the pages or projects that stood in the way. */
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

export function HandoverFields({ handover }: { handover: ProjectHandover }) {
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
    const found = await findManagerAction(handover.workspaceId, email).catch(
      () => ({ error: NO_ANSWER.message }),
    );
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
              label="Rolle der Gruppe im Projekt"
              value={roleId}
              onChange={(event) => handover.setRoleId(event.target.value)}
              options={setup.roles}
            />
          )}
        </>
      )}
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-1">Verwalter</legend>
        {!setup.me.mayCreate && (
          <p>
            Verwalten muss jemand, der Projekte anlegen darf, und du siehst das
            Projekt danach nur noch über die Gruppe.
          </p>
        )}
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

export function ProjectsPreviewNote({ preview }: { preview: ProjectsPreview }) {
  const { projects, newReaders, losingReaders, tasks } = preview;
  return (
    <section
      aria-label="Vorschau"
      className="border-line rounded-box flex flex-col gap-2 border p-3 text-sm"
    >
      {preview.message && <Notice tone="error">{preview.message}</Notice>}
      {projects.map((project) => (
        <p key={project.id} className="wrap-anywhere">
          Mit „{project.name}“ ziehen{" "}
          {count(project.tasks, "Aufgabe", "Aufgaben")},{" "}
          {count(project.pages, "Seite", "Seiten")},{" "}
          {count(project.files, "Datei", "Dateien")} und{" "}
          {count(project.boards, "Board", "Boards")} um.
        </p>
      ))}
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
      <HistoryReaders readers={preview.newHistoryReaders} />
      <EndingSharesNote {...preview.endingShares} />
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
      <p>
        <strong>Die Übergabe ist endgültig.</strong> Ein Projekt kommt nicht in
        deinen Bereich zurück.
      </p>
      <p>
        {preview.losesOwnAccess
          ? projects.length === 1
            ? "Du selbst verlierst dadurch den Zugriff."
            : "Du selbst verlierst dadurch bei mindestens einem Projekt den Zugriff."
          : "Du selbst behältst den Zugriff."}
      </p>
    </section>
  );
}

export function HandoverProjectSheet({
  workspaceId,
  project,
  onClose,
}: {
  workspaceId: string;
  project: HandedProject;
  onClose: () => void;
}) {
  const handover = useProjectHandover(workspaceId, [project]);
  const { setup, preview, refusal } = handover;
  return (
    <FormSheet
      title={`„${project.name}“ ans Team übergeben`}
      submit={setup ? (preview ? "Übergeben" : "Weiter") : null}
      error={undefined}
      onClose={onClose}
      onSend={async () => {
        if (await handover.send()) onClose();
      }}
    >
      <p>
        Das Projekt zieht mit allen Aufgaben, Seiten und Dateien aus deinem
        Bereich ins Team.
      </p>
      {refusal && <RefusalNote refusal={refusal} names={[project]} />}
      <HandoverFields handover={handover} />
      <div aria-live="polite">
        {preview && <ProjectsPreviewNote preview={preview} />}
      </div>
    </FormSheet>
  );
}

const Ask = createContext<(project: HandedProject) => void>(() => {});

/** Holds the dialog outside of the rows, which go with their projects. */
export function ProjectHandoverHost({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: ReactNode;
}) {
  const [asked, setAsked] = useState<HandedProject | null>(null);
  return (
    <Ask value={setAsked}>
      {children}
      {asked && (
        <HandoverProjectSheet
          workspaceId={workspaceId}
          project={asked}
          onClose={() => setAsked(null)}
        />
      )}
    </Ask>
  );
}

export function ProjectHandoverMenu({ project }: { project: HandedProject }) {
  const ask = useContext(Ask);
  return (
    <Menu
      label={`Aktionen für Projekt ${project.name}`}
      look="quiet"
      items={[{ id: "handover", label: "Ans Team übergeben", icon: "users" }]}
      onSelect={() => ask(project)}
    />
  );
}
