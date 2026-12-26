"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { DeletePlaceSheet } from "@/app/_ui/delete-place";
import { NO_VALUE } from "@/app/_ui/display-options";
import { laneId } from "@/app/_ui/lane";
import type { Draft } from "@/app/_ui/rename";
import { ArchiveProjectConfirm, placeForm } from "@/app/_ui/sidebar-actions";
import { projectPath } from "@/lib/auth/routes";
import {
  addProjectAction,
  archiveProjectAction,
  setProjectStatusAction,
} from "./actions";
import { PeriodSheet } from "./period-sheet";

/** What the browser needs of a project to change it. */
export type ProjectRow = {
  id: string;
  name: string;
  version: number;
  archived: boolean;
  /** The server decides again; without it nothing of the project can be changed here. */
  canManage: boolean;
  statusId: string | null;
  /** YYYY-MM-DD */
  startDate: string | null;
  targetDate: string | null;
};

type Message = {
  tone: "info" | "error";
  text: string;
  /** Leads to a project that the display may leave out. */
  href?: string;
};

type Actions = {
  workspaceId: string;
  /** Those a project can get, in the order of the catalog. */
  statuses: { id: string; name: string }[];
  isAdding: boolean;
  startAdding: () => void;
  stopAdding: () => void;
  create: (name: string) => Promise<string | void>;
  /** What is typed as the name of the new and of the renamed project. */
  newName: Draft;
  editedName: Draft;
  /** As it was when renaming began, so that a change of others is noticed. */
  renaming: ProjectRow | null;
  setRenaming: (project: ProjectRow | null) => void;
  setStatus: (
    project: Pick<ProjectRow, "id" | "version">,
    statusId: string | null,
  ) => void;
  /** Asks when it begins and ends. */
  askPeriod: (project: ProjectRow) => void;
  askArchive: (project: ProjectRow) => void;
  askDelete: (project: ProjectRow) => void;
  message: Message | null;
  tell: (message: Message | null) => void;
  pending: boolean;
};

const Context = createContext<Actions | null>(null);

export function useProjects(): Actions {
  const value = useContext(Context);
  if (!value) throw new Error("outside of ProjectActions");
  return value;
}

function useDraftText(): Draft {
  const text = useRef("");
  return {
    read: () => text.current,
    write: (next) => {
      text.current = next;
    },
  };
}

const NO_ANSWER =
  "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.";

/**
 * Creating and changing projects from the overview. The state lives here and not in the rows, which
 * come, go and change their group when the page reloads.
 */
export function ProjectActions({
  workspaceId,
  statuses,
  children,
}: Pick<Actions, "workspaceId" | "statuses"> & { children: ReactNode }) {
  const [isAdding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<ProjectRow | null>(null);
  const [dating, setDating] = useState<ProjectRow | null>(null);
  const [archiving, setArchiving] = useState<ProjectRow | null>(null);
  const [deleting, setDeleting] = useState<ProjectRow | null>(null);
  const [message, tell] = useState<Message | null>(null);
  /** The project just changed, whose row may be a new one or gone. */
  const [changed, setChanged] = useState<{ id: string; lane?: string } | null>(
    null,
  );
  const [pending, start] = useTransition();
  const newName = useDraftText();
  const editedName = useDraftText();

  // The focus was on the menu of a row that is gone.
  useEffect(() => {
    if (!changed || document.activeElement !== document.body) return;
    const { id, lane } = changed;
    const place =
      document.querySelector<HTMLElement>(`[data-project="${id}"] button`) ??
      (lane && document.getElementById(laneId(lane))) ??
      document.querySelector<HTMLElement>("[data-projects]");
    if (place) place.focus({ preventScroll: true });
  }, [changed]);

  /** The answer takes effect together with the page that comes with it. */
  function send(
    project: { id: string; lane?: string },
    act: () => Promise<Message | null>,
  ) {
    tell(null);
    start(async () => {
      const answer = await act().catch((): Message => ({
        tone: "error",
        text: NO_ANSWER,
      }));
      start(() => {
        tell(answer);
        setChanged({ ...project });
      });
    });
  }

  const actions: Actions = {
    workspaceId,
    statuses,
    isAdding,
    startAdding() {
      tell(null);
      setAdding(true);
    },
    stopAdding: () => setAdding(false),
    async create(name) {
      const added = await addProjectAction(workspaceId, name);
      if (added.status === "error") return added.message;
      tell({
        tone: "info",
        text: `Projekt „${added.name}“ angelegt.`,
        href: projectPath(workspaceId, added.id),
      });
    },
    newName,
    editedName,
    renaming,
    setRenaming,
    setStatus: ({ id, version }, statusId) =>
      send({ id, lane: statusId ?? NO_VALUE }, async () => {
        const answer = await setProjectStatusAction(id, version, statusId);
        return { tone: answer.tone, text: answer.message };
      }),
    askPeriod(project) {
      tell(null);
      setDating(project);
    },
    askArchive: setArchiving,
    askDelete: setDeleting,
    message,
    tell,
    pending,
  };

  return (
    <Context value={actions}>
      {children}
      {dating && (
        <PeriodSheet project={dating} onClose={() => setDating(null)} />
      )}
      {archiving && (
        <ArchiveProjectConfirm
          name={archiving.name}
          onClose={() => setArchiving(null)}
          onConfirm={() => {
            setArchiving(null);
            send(archiving, async () => {
              const state = await archiveProjectAction(
                null,
                placeForm("project", archiving),
              );
              return state && { tone: state.tone, text: state.message };
            });
          }}
        />
      )}
      {deleting && (
        <DeletePlaceSheet
          place={{ ...deleting, kind: "project" }}
          onClose={() => setDeleting(null)}
        />
      )}
    </Context>
  );
}
