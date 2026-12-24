"use client";

import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useEffect,
  type ReactNode,
} from "react";
import type { Drop } from "@/app/_ui/drag";
import { Notice } from "@/app/_ui/form";
import { arrangeAction, type ArrangeState } from "./arrange-actions";
import { END, FRONT, type Move, type MoveChoice } from "./move-target";
import { TaskDragArea, TaskMoveMenu } from "./project-move";

type Arrange = {
  state: ArrangeState;
  /** The action for a visible form. */
  action: (form: FormData) => void;
  pending: boolean;
  projectId: string;
  send: (fields: Record<string, string | number>) => void;
  move: (taskId: string, move: Move) => void;
};

const Context = createContext<Arrange | null>(null);

export function useArrange(): Arrange {
  const value = useContext(Context);
  if (!value) throw new Error("outside of ArrangeProvider");
  return value;
}

/** Moves a task within the view; null where it has no order and no sections to choose from. */
export const useMove = () => useContext(Context)?.move ?? null;

/**
 * Puts the focus on the menu of the moved task. A task that changed its place is a new row, and the
 * focus would be lost with the old one.
 */
export function focusMoved(taskId: string) {
  if (document.activeElement !== document.body) return;
  document
    .querySelector<HTMLElement>(
      `[data-drag-item="${taskId}"] [data-drag-menu] button`,
    )
    ?.focus();
}

/**
 * One action for all that orders the list. Its state lives above the groups, so that the answer
 * survives a row or section that moves or goes away.
 */
export function ArrangeProvider({
  projectId,
  versions,
  ordered = true,
  className = "flex flex-col gap-2",
  children,
}: {
  projectId: string;
  /** Placement version of every shown task, while tasks can be moved. */
  versions: Record<string, number> | null;
  /** Whether a dropped task takes the place it was dropped on, or only the section. */
  ordered?: boolean;
  /** Of the area around the groups. */
  className?: string;
  children: ReactNode;
}) {
  const [state, action, pending] = useActionState(arrangeAction, null);
  useEffect(() => {
    if (state?.ok && state.intent === "move-task") focusMoved(state.target);
  }, [state]);
  const send: Arrange["send"] = (fields) => {
    const form = new FormData();
    for (const [name, value] of Object.entries({ projectId, ...fields })) {
      form.set(name, String(value));
    }
    startTransition(() => action(form));
  };
  const move: Arrange["move"] = (taskId, { section, after }) => {
    const version = versions?.[taskId];
    if (version === undefined) return;
    send({ intent: "move-task", taskId, version, section, after });
  };
  const drop = ({ item, list, after }: Drop) =>
    move(item, { section: list, after: ordered ? (after ?? FRONT) : END });
  // A failed creation is shown beside its form.
  const failed =
    state && !state.ok && state.intent !== "create-section"
      ? state.message
      : null;
  return (
    <Context value={{ state, action, pending, projectId, send, move }}>
      {/* Carries the action reference, so that every change can also be posted without script. */}
      <form action={action} hidden data-arrange>
        <input type="hidden" name="projectId" value={projectId} />
      </form>
      <p role="status" className="sr-only">
        {pending ? "Wird gespeichert." : state?.ok ? state.message : ""}
      </p>
      {failed && (
        <div className="sticky top-0 z-10">
          <Notice tone="error">{failed}</Notice>
        </div>
      )}
      <TaskDragArea onDrop={versions ? drop : undefined} className={className}>
        {children}
      </TaskDragArea>
    </Context>
  );
}

/** The way to move a task without dragging it. */
export function MoveMenu({
  taskId,
  title,
  choices,
}: {
  taskId: string;
  title: string;
  choices: MoveChoice[];
}) {
  const { move } = useArrange();
  return (
    <TaskMoveMenu
      entry={taskId}
      title={title}
      items={choices.map(({ id, label, disabled }) => ({
        id,
        label,
        disabled,
      }))}
      onSelect={(chosen) => {
        const choice = choices.find(({ id }) => id === chosen)!;
        move(taskId, { section: choice.section, after: choice.after });
      }}
    />
  );
}
