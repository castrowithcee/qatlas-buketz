"use client";

import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Notice } from "@/app/_ui/form";
import { setStatusAction, type StatusState } from "./actions";
import { focusMoved } from "./arrange";
import { FillSheet } from "./fill-sheet";

type StatusChange = {
  state: StatusState;
  /** The action for a visible form. */
  action: (form: FormData) => void;
  pending: boolean;
  /** The project the status of the task is changed in. */
  projectOf: (taskId: string) => string;
  /** Null when the tasks are of several projects. */
  projectId: string | null;
  /** Keeps where the focus is, to return there from a sheet. */
  remember: () => void;
};

const Context = createContext<StatusChange | null>(null);

export function useStatusChange(): StatusChange {
  const value = useContext(Context);
  if (!value) throw new Error("outside of StatusChangeProvider");
  return value;
}

/** Sends a status without a form. */
export function useSetStatus() {
  const { action, projectOf, remember } = useStatusChange();
  return (taskId: string, version: number, status: string) => {
    const form = new FormData();
    form.set("projectId", projectOf(taskId));
    form.set("taskId", taskId);
    form.set("version", String(version));
    form.set("status", status);
    remember();
    startTransition(() => action(form));
  };
}

/**
 * The state lives above the groups: a conflict can take the task to another group, and the message
 * would be lost with the old row.
 */
export function StatusChangeProvider({
  projectId,
  children,
}: {
  /** That of all tasks, or by task id that of each. */
  projectId: string | Record<string, string>;
  children: ReactNode;
}) {
  const [state, action, pending] = useActionState(setStatusAction, null);
  // The answer whose sheet was closed, and what saving from the sheet had to say.
  const [closed, setClosed] = useState<{
    state: StatusState;
    notice?: string;
  } | null>(null);
  const opener = useRef<HTMLElement>(null);
  const remember = () => {
    opener.current = document.activeElement as HTMLElement;
  };
  const done = state !== null && closed?.state === state;
  const fill = done ? undefined : state?.fill;
  function close(notice?: string) {
    const taskId = state!.taskId;
    setClosed({ state, notice });
    // After the sheet has put the focus back to where it was.
    setTimeout(() => {
      if (opener.current?.isConnected) opener.current.focus();
      focusMoved(taskId);
    });
  }
  const shared = typeof projectId === "string" ? projectId : null;
  const projectOf = (taskId: string) =>
    typeof projectId === "string" ? projectId : projectId[taskId]!;
  return (
    <Context
      value={{
        state,
        action,
        pending,
        projectId: shared,
        projectOf,
        remember,
      }}
    >
      {done
        ? closed.notice && (
            <div className="sticky top-0 z-10">
              <Notice>{closed.notice}</Notice>
            </div>
          )
        : state &&
          (!state.ok || state.notice) && (
            <div className="sticky top-0 z-10">
              <Notice tone={state.ok ? "info" : "error"}>
                {state.message}
              </Notice>
            </div>
          )}
      {children}
      {fill && <FillSheet fill={fill} onClose={() => close()} onDone={close} />}
    </Context>
  );
}
