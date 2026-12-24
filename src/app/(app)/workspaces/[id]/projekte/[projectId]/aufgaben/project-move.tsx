"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Select } from "@/app/_ui/choice";
import { DragArea, type Drop } from "@/app/_ui/drag";
import { Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { NewReaders } from "@/app/_ui/new-readers";
import { offerUndo } from "@/app/_ui/undo";
import { taskPath } from "@/lib/auth/routes";
import type { CompleteAnswer, Fill } from "./actions";
import { NO_ANSWER } from "./detail/use-send";
import { FillSheet } from "./fill-sheet";
import type { MovableTask, TaskPlace } from "./place";
import {
  moveToProjectAction,
  type ProjectMoveAnswer,
} from "./project-move-actions";

type Preview = Extract<ProjectMoveAnswer, { status: "preview" }>;
/** A move as far as it is known. While something is missing, a sheet asks for it. */
type Asked = {
  task: MovableTask;
  /** Ids of the projects. */
  from?: string;
  to?: string;
  preview?: Preview;
  fill?: Fill;
  /** What was entered for `fill`. */
  filled?: [string, FormDataEntryValue][];
};

type ProjectMove = {
  canMove: (entry: string) => boolean;
  /** Asks where the task goes. */
  open: (entry: string) => void;
  drop: (drop: Drop) => void;
  /** What a drop outside of the view does; null where the task cannot go. */
  describe: (drop: Drop) => string | null;
};
/** Null: the rights allow no such move here. */
const Context = createContext<ProjectMove | null>(null);
export const useProjectMove = () => useContext(Context);

const GONE =
  "Die Aufgabe lässt sich hier nicht mehr verschieben. Nichts wurde geändert, du siehst den aktuellen Stand.";

/** `projectId` is the project that the task leaves. */
async function request(
  place: { workspaceId: string; projectId: string; taskId: string },
  fields: Record<string, string>,
  filled: Asked["filled"] = [],
): Promise<ProjectMoveAnswer> {
  const form = new FormData();
  for (const [name, value] of Object.entries({ ...place, ...fields })) {
    form.set(name, value);
  }
  for (const [name, value] of filled) form.append(name, value);
  const opened = taskPath(place.workspaceId, place.projectId, "");
  const { pathname } = window.location;
  if (pathname.startsWith(opened)) {
    form.set("openTaskId", pathname.slice(opened.length));
  }
  return moveToProjectAction(null, form).catch(() => ({
    status: "refused",
    message: NO_ANSWER,
  }));
}

/**
 * Moves tasks of a view to other projects, by dropping them on one or through their menu. Sheets
 * and messages live here and not in the rows, which go with the tasks.
 */
export function ProjectMoveProvider({
  workspaceId,
  projects,
  isAllowed,
  tasks,
  children,
}: {
  workspaceId: string;
  projects: TaskPlace["moveProjects"];
  /** By the rights alone, so that it does not change with the tasks that are shown. */
  isAllowed: boolean;
  /** By their entry, see movableTasks. */
  tasks: Record<string, MovableTask>;
  children: ReactNode;
}) {
  const router = useRouter();
  const [, action] = useActionState(moveToProjectAction, null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const targets = projects.filter(({ archived }) => !archived);

  // The row that was used is gone with its task. The focus must not be lost with it.
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    if (document.activeElement === document.body) {
      root.current!.focus({ preventScroll: true });
    }
  }, [tasks]);

  /** Shows what came of a move, wherever the page is by now. */
  function follow(left: boolean, to: string) {
    if (!left) return router.refresh();
    // The project of the address has no page for the open task any more.
    if (document.querySelector("[data-side-panel]")) {
      // Only the address of the view behind it knows its display.
      window.addEventListener("popstate", () => setTimeout(router.refresh), {
        once: true,
      });
      return router.back();
    }
    const openTaskId = window.location.pathname.split("/").at(-1)!;
    router.replace(taskPath(workspaceId, to, openTaskId));
  }

  function offerBack(
    { message, undo }: { message: string; undo?: string },
    taskId: string,
    from: string,
    to: string,
  ) {
    offerUndo({
      text: message,
      undo: async () => {
        const answer = await request(
          { workspaceId, projectId: to, taskId },
          { undo: undo! },
        );
        const ok = answer.status === "moved";
        if (ok) follow(answer.left, from);
        else if (answer.message !== NO_ANSWER) router.refresh();
        return { ok, message: answer.message };
      },
    });
  }

  /** Afterwards it is done, refused, or a sheet asks for what is missing. */
  async function move(next: Asked): Promise<ProjectMoveAnswer> {
    const { task, preview, filled } = next;
    const from = next.from!;
    const to = next.to!;
    setError(null);
    setBusy(true);
    const answer = await request(
      { workspaceId, projectId: from, taskId: task.id },
      {
        targetId: to,
        version: String(task.version),
        ...(preview && { seen: preview.seen }),
      },
      filled,
    );
    setBusy(false);
    if (answer.status === "moved") {
      setAsked(null);
      moved.current = true;
      follow(answer.left, to);
      offerBack(answer, task.id, from, to);
      return answer;
    }
    const version = answer.version ?? task.version;
    const known = { ...next, task: { ...task, version } };
    if (answer.status === "refused") {
      setAsked((open) => open && { ...open, task: known.task });
      if (answer.message !== NO_ANSWER) router.refresh();
      return answer;
    }
    setAsked(
      answer.status === "preview"
        ? { ...known, preview: answer, fill: undefined }
        : { ...known, fill: answer.fill },
    );
    return answer;
  }

  const sourcesFor = (task: MovableTask, to: string) =>
    task.sources.filter(({ id }) => id !== to);

  const value: ProjectMove = {
    canMove: (entry) => (tasks[entry]?.sources.length ?? 0) > 0,
    open: (entry) => {
      setError(null);
      setAsked({ task: tasks[entry]! });
    },
    drop: async ({ item, zone }) => {
      const task = tasks[item];
      const to = zone!.id;
      const sources = task ? sourcesFor(task, to) : [];
      if (!task || sources.length === 0) {
        setError(GONE);
        return router.refresh();
      }
      setError(null);
      if (sources.length > 1) return setAsked({ task, to });
      const answer = await move({ task, to, from: sources[0]!.id });
      if (answer.status === "refused") setError(answer.message);
    },
    describe: ({ item, into, zone }) => {
      const task = tasks[item];
      return into &&
        zone?.kind === "project" &&
        targets.some(({ id }) => id === zone.id) &&
        // One that went away while it is dragged is still taken: the drop says so.
        (!task || sourcesFor(task, zone.id).length > 0)
        ? `Nach „${zone.name}“ verschieben`
        : null;
    },
  };

  const nameOf = (id: string | undefined) =>
    projects.find((project) => project.id === id)?.name ?? "";
  const close = () => setAsked(null);
  return (
    <div
      ref={root}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-2 outline-none"
    >
      {isAllowed && (
        // Carries the action reference, so that every move can also be posted without script.
        <form action={action} hidden data-project-move>
          <input type="hidden" name="workspaceId" value={workspaceId} />
        </form>
      )}
      <p role="status" className="sr-only">
        {busy && "Wird gesendet."}
      </p>
      {error && (
        <div className="bg-bg rounded-box sticky top-0 z-10">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <Context value={isAllowed ? value : null}>{children}</Context>
      {asked && !asked.fill && !asked.preview && (
        <TargetSheet
          asked={asked}
          targets={targets.filter(
            ({ id }) => sourcesFor(asked.task, id).length > 0,
          )}
          onMove={move}
          onClose={close}
        />
      )}
      {asked?.preview && !asked.fill && (
        <PreviewSheet
          asked={asked}
          preview={asked.preview}
          from={nameOf(asked.from)}
          to={nameOf(asked.to)}
          onMove={move}
          onClose={close}
        />
      )}
      {asked?.fill && (
        <FillSheet
          fill={asked.fill}
          reason={(title) =>
            `„${title}“ kommt erst nach „${nameOf(asked.to)}“, wenn diese Felder ausgefüllt sind.`
          }
          submit="Speichern und verschieben"
          complete={async (_, form): Promise<CompleteAnswer> => {
            const names = form.getAll("fill").map(String);
            const filled = [...form].filter(
              ([name]) =>
                name === "fill" || names.some((one) => name.startsWith(one)),
            );
            const answer = await move({ ...asked, filled });
            return answer.status === "refused" || answer.status === "fill"
              ? { ...answer, status: "refused" }
              : { status: "saved" };
          }}
          onClose={close}
          onDone={() => {}}
        />
      )}
    </div>
  );
}

/** Only a refusal is shown in the sheet itself. */
const errorOf = ({ status, message }: ProjectMoveAnswer) =>
  status === "refused" ? message : undefined;

const titleOf = ({ task }: Asked) => `„${task.title}“ verschieben`;

/** Asks for the project the task goes to and, where that is not clear, for the one it leaves. */
function TargetSheet({
  asked,
  targets,
  onMove,
  onClose,
}: {
  asked: Asked;
  targets: { id: string; name: string }[];
  onMove: (asked: Asked) => Promise<ProjectMoveAnswer>;
  onClose: () => void;
}) {
  const [to, setTo] = useState(asked.to ?? "");
  const [error, setError] = useState<string>();
  const sources = asked.task.sources.filter(({ id }) => id !== to);
  return (
    <FormSheet
      title={titleOf(asked)}
      submit="Verschieben"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        setError(undefined);
        const from = sources.length > 1 ? form.get("from") : sources[0]?.id;
        setError(errorOf(await onMove({ ...asked, to, from: String(from) })));
      }}
    >
      <Select
        label="Neues Projekt"
        name="to"
        required
        data-autofocus={asked.to ? undefined : ""}
        empty="Projekt wählen"
        options={targets}
        value={to}
        onChange={(event) => setTo(event.target.value)}
      />
      {to && sources.length > 1 && (
        <Select
          // The choice may be the new project now.
          key={to}
          label="Welches Projekt verlässt die Aufgabe dafür?"
          name="from"
          required
          data-autofocus={asked.to ? "" : undefined}
          empty="Projekt wählen"
          options={sources}
        />
      )}
    </FormSheet>
  );
}

function PreviewSheet({
  asked,
  preview: { message, newReaders, losesAccess, releasesAssignee, subtasks },
  from,
  to,
  onMove,
  onClose,
}: {
  asked: Asked;
  preview: Preview;
  /** Names of the projects. */
  from: string;
  to: string;
  onMove: (asked: Asked) => Promise<ProjectMoveAnswer>;
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  return (
    <FormSheet
      title={titleOf(asked)}
      submit="Jetzt verschieben"
      error={error ?? (message || undefined)}
      onClose={onClose}
      onSend={async () => {
        setError(undefined);
        setError(errorOf(await onMove(asked)));
      }}
    >
      <section
        aria-label="Vorschau"
        aria-live="polite"
        className="border-line rounded-box flex flex-col gap-2 border p-3 wrap-anywhere"
      >
        <p>{`Die Aufgabe verlässt „${from}“ und liegt danach in „${to}“.`}</p>
        {subtasks > 0 && (
          <p>
            {subtasks === 1
              ? "1 Unteraufgabe kommt mit."
              : `${subtasks} Unteraufgaben kommen mit.`}
          </p>
        )}
        <NewReaders readers={newReaders} />
        {losesAccess && (
          <p>{`Wer sie nur über „${from}“ sieht, sieht sie danach nicht mehr.`}</p>
        )}
        {releasesAssignee && (
          <p>
            Eine zuständige Person kann dann nicht mehr bearbeiten und wird
            ausgetragen.
          </p>
        )}
      </section>
    </FormSheet>
  );
}

/** The DragArea of a view of tasks. What is dropped within it is up to the view. */
export function TaskDragArea({
  onDrop,
  className,
  children,
}: {
  onDrop?: (drop: Drop) => void;
  className: string;
  children: ReactNode;
}) {
  const projectMove = useContext(Context);
  if (!projectMove && !onDrop)
    return <div className={className}>{children}</div>;
  return (
    <DragArea
      onDrop={(drop) => (drop.zone ? projectMove!.drop(drop) : onDrop?.(drop))}
      label={(drop) => (drop.zone ? (projectMove?.describe(drop) ?? null) : "")}
      className={className}
    >
      {children}
    </DragArea>
  );
}

const TO_PROJECT = "to-project";

/** Every move of a task without dragging it: those of the view, and the one to another project. */
export function TaskMoveMenu({
  entry,
  title,
  items = [],
  onSelect,
}: {
  /** See entryOf. */
  entry: string;
  title: string;
  items?: MenuItem[];
  onSelect?: (id: string) => void;
}) {
  const projectMove = useContext(Context);
  const all = projectMove?.canMove(entry)
    ? [
        ...items,
        {
          id: TO_PROJECT,
          label: "In ein anderes Projekt verschieben",
          separated: items.length > 0,
        },
      ]
    : items;
  if (all.length === 0) return null;
  return (
    <span data-drag-menu className="contents">
      <Menu
        label={`Verschieben: ${title}`}
        look="quiet"
        icon="move"
        items={all}
        onSelect={(id) =>
          id === TO_PROJECT ? projectMove!.open(entry) : onSelect?.(id)
        }
      />
    </span>
  );
}
