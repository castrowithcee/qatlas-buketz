"use client";

import { useRouter, useSelectedLayoutSegments } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { Button } from "@/app/_ui/button";
import {
  followChanges,
  shownIn,
  shownInPersonal,
  type Change,
  type Connection,
} from "@/app/_ui/follow-changes";
import { Notice } from "@/app/_ui/form";
import { ItemSheet } from "@/app/_ui/item-view";
import { AccessLost, ConnectionBanner, takeLost } from "@/app/_ui/live-place";
import { useOpening, type Opening } from "@/app/_ui/page-loading/opening";
import { ConnectionTold } from "@/app/_ui/save-state";
import {
  dropPageData,
  handOver,
  OfferedTexts,
  takeHandedOver,
  UNAVAILABLE,
  type OwnText,
} from "@/app/_ui/own-text";
import { RescuedTextSheet } from "@/app/_ui/rescued-text";
import { projectKey, unsentBelow } from "@/app/_ui/use-save";
import { projectPath } from "@/lib/auth/routes";
import type { MyTaskProject } from "@/lib/tasks/mine";
import { TaskBones } from "../projekte/[projectId]/aufgaben/detail/task-bones";
import { PaneHead } from "../projekte/[projectId]/aufgaben/detail/task-pane";
import { isTaskId } from "../projekte/[projectId]/aufgaben/detail/task-id";
import { useTaskWay } from "../projekte/[projectId]/aufgaben/detail/use-task-way";
import { UndoNotice } from "../projekte/[projectId]/einstellungen/papierkorb/undo-notice";

/** What list, board and table of several projects show. The stream does not say whose task it is. */
const SHOWN = new Set([
  "task",
  "project",
  "project_member",
  "project_group",
  "workspace_member",
  "task_status",
  "task_type",
  "label",
  "field_definition",
  "field_option",
  "project_field",
]);

type PaneProject = Pick<
  MyTaskProject,
  "id" | "name" | "color" | "personalAreaId"
>;

const LoseContext = createContext<(projectId: string) => void>(() => {});

/** In the place of a task whose project the account does not see. */
export function LostTask({ projectId }: { projectId: string }) {
  const lose = useContext(LoseContext);
  useEffect(() => lose(projectId), [lose, projectId]);
  return null;
}

const TASK_ADDRESS =
  /^\/workspaces\/([^/]+)\/projekte\/([^/]+)\/aufgaben\/([^/]+)$/;

/** The task opened from the view behind it; closing goes back in the history. */
function TaskSheet({
  workspaceId,
  only,
  project,
  isOpen,
  opening,
  children,
}: {
  /** Of the shown task. */
  workspaceId: string;
  /** The workspace whose tasks the view behind catches, undefined for all. */
  only: string | undefined;
  project: PaneProject | undefined;
  /** Else there is only the one that is opening. */
  isOpen: boolean;
  opening: Opening | null;
  children: ReactNode;
}) {
  const close = useTaskWay(
    ({ pathname, search }) => {
      const [, inWorkspace, , taskId] = TASK_ADDRESS.exec(pathname) ?? [];
      return isTaskId(taskId ?? "") && (!only || only === inWorkspace)
        ? pathname + search
        : null;
    },
    isOpen,
    opening?.giveUp,
  );
  return (
    <ItemSheet
      title="Aufgabe"
      head={
        project && (
          <PaneHead
            href={projectPath(workspaceId, project.id)}
            id={project.id}
            name={project.name}
            color={project.color}
          />
        )
      }
      onClose={isOpen ? close : opening!.giveUp}
      ahead={opening ? <TaskBones known={opening.known} /> : undefined}
    >
      {children}
    </ItemSheet>
  );
}

/**
 * Keeps a view of tasks from several projects and the task opened from it up to date. A project that
 * the account loses takes only its own tasks with it. Without a workspace the view may hold anything,
 * then only what concerns the open task is followed.
 */
export function LiveTasks({
  accountId,
  workspaceId: only,
  projects,
  back,
  task,
  children,
}: {
  accountId: string;
  workspaceId?: string;
  projects: PaneProject[];
  /** The way out when the account loses what it had open. */
  back: { href: string; label: string };
  /** The slot @task. */
  task: ReactNode;
  children: ReactNode;
}) {
  const router = useRouter();
  const [connection, setConnection] = useState<Connection>("ok");
  const [refreshing, startRefresh] = useTransition();
  const follower = useRef<ReturnType<typeof followChanges>>(null);

  const segments = useSelectedLayoutSegments("task");
  const [slot, projectId, , taskId] = segments.slice(-4);
  const inSlot = slot === (only ? "(..)projekte" : "projekte");
  const isOpen = inSlot && isTaskId(taskId ?? "");
  const openProject = isOpen ? projectId! : null;
  const workspaceId = only ?? (isOpen ? segments.at(-5)! : null);
  const opened = useRef(openProject);
  const project = projects.find(({ id }) => id === openProject);
  const opening = useOpening();
  const [, openingIn, openingProject] =
    TASK_ADDRESS.exec(opening?.pathname ?? "") ?? [];
  const inPersonalArea = Boolean(project?.personalAreaId);
  const concernsOpen = useRef<(change: Change) => boolean>(() => false);
  useLayoutEffect(() => {
    opened.current = openProject;
    concernsOpen.current = openProject
      ? (inPersonalArea ? shownInPersonal : shownIn)(openProject)
      : () => false;
  }, [openProject, inPersonalArea]);
  // The form for a new task is caught by the slot as well.
  const whole = inSlot && !isOpen;
  useEffect(() => {
    if (whole) window.location.reload();
  }, [whole]);
  // The notice about a deleted task outlives its sheet.
  const [lastProject, setLastProject] = useState(openProject);
  if (openProject && openProject !== lastProject) setLastProject(openProject);

  /** Whether the view waits for its state without a lost project. */
  const [clearing, setClearing] = useState(false);
  const [lost, setLost] = useState<OwnText[] | null>(null);
  const lostTexts = useRef<OwnText[]>([]);
  const leaving = useRef(false);

  /** Only a load drops what the router remembers. The page after it offers the texts. */
  const leave = useCallback(
    (gone: string, wasOpen: boolean) =>
      takeLost(accountId, gone, (texts, complete) => {
        const all = [...lostTexts.current, ...texts];
        setLost(all);
        if (!complete) return;
        lostTexts.current = all;
        if (!handOver(accountId, all) || leaving.current) return;
        leaving.current = true;
        if (!wasOpen) return window.location.reload();
        // Only the address behind the task knows the display.
        window.addEventListener(
          "popstate",
          () => {
            handOver(accountId, lostTexts.current, window.location.href);
            window.location.reload();
          },
          { once: true },
        );
        window.history.back();
      }),
    [accountId],
  );

  const lose = useCallback(
    (gone: string, wasOpen: boolean) => {
      const entered = unsentBelow(projectKey(accountId, gone)).length > 0;
      if (wasOpen || entered) return leave(gone, wasOpen);
      dropPageData();
      setLastProject((last) => (last === gone ? null : last));
      // Everything goes at once, also what an open cell of the table remembers.
      setClearing(true);
      startRefresh(() => {
        router.refresh();
        setClearing(false);
      });
    },
    [accountId, router, leave],
  );

  useEffect(() => {
    if (!workspaceId) return;
    const following = followChanges({
      workspaceId,
      concerns: (change) =>
        // What was lost is dealt with at once.
        change.kind !== "access_lost" &&
        ((only !== undefined && SHOWN.has(change.type)) ||
          concernsOpen.current(change)),
      refresh: () => startRefresh(() => router.refresh()),
      onProjectLost: (gone) => lose(gone, gone === opened.current),
      onConnection(next) {
        setConnection(next);
        // The whole workspace: the address behind has no page any more.
        if (next === "lost") {
          leave(opened.current ?? "", opened.current !== null);
        }
      },
    });
    follower.current = following;
    return following.stop;
  }, [workspaceId, only, router, lose, leave]);
  useEffect(() => {
    if (!refreshing) follower.current?.refreshed();
  }, [refreshing]);

  const loseOpen = useCallback((gone: string) => lose(gone, true), [lose]);

  if (lost) {
    return <AccessLost texts={lost} back={back} />;
  }
  return (
    <LoseContext value={loseOpen}>
      <ConnectionTold value={workspaceId ? connection : null}>
        <RescuedTextSheet />
        <LostBefore accountId={accountId} />
        {clearing ? <p role="status">Wird aktualisiert …</p> : children}
        {(isOpen || opening) && (
          <TaskSheet
            workspaceId={openingIn ?? workspaceId!}
            only={only}
            project={
              opening
                ? projects.find(({ id }) => id === openingProject)
                : project
            }
            isOpen={isOpen}
            opening={opening}
          >
            {task}
          </TaskSheet>
        )}
      </ConnectionTold>
      {workspaceId && <ConnectionBanner connection={connection} />}
      {lastProject && <UndoNotice key={lastProject} projectId={lastProject} />}
    </LoseContext>
  );
}

/** What was entered in a project that got lost before this load of the page. */
function LostBefore({ accountId }: { accountId: string }) {
  const [texts, setTexts] = useState<OwnText[] | null>(null);
  useEffect(() => {
    const own = takeHandedOver(accountId);
    // Taking them changes the store, so it cannot happen while rendering.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (own) setTexts(own);
  }, [accountId]);
  if (!texts) return null;
  return (
    <section
      aria-label={UNAVAILABLE}
      className="border-control rounded-box flex flex-col items-start gap-3 border p-3"
    >
      <Notice>Ein Projekt oder eine Aufgabe ist nicht mehr verfügbar.</Notice>
      <OfferedTexts texts={texts} />
      <Button onClick={() => setTexts(null)}>Hinweis schließen</Button>
    </section>
  );
}
