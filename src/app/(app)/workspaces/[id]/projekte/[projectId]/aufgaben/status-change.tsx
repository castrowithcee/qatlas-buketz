"use client";

import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Notice } from "@/app/_ui/form";
import { offerUndo } from "@/app/_ui/undo";
import { setStatusAction, type StatusState } from "./actions";
import { focusMoved } from "./arrange";
import { NO_ANSWER } from "./detail/use-send";
import { FillSheet } from "./fill-sheet";

type Undo = {
  /** What was done. */
  text: string;
  title: string;
  /** The status before. */
  before: string;
};
type AskedBack = Undo & { projectId: string; taskId: string; status: string };

type StatusChange = {
  state: StatusState;
  /** The action for a visible form. */
  action: (form: FormData) => void;
  pending: boolean;
  /** The project the status of the task is changed in. */
  projectOf: (taskId: string) => string;
  /** Null when the tasks are of several projects. */
  projectId: string | null;
  offerBack: (asked: AskedBack | null) => void;
  /** Keeps where the focus is, to return there from a sheet. */
  remember: () => void;
};

const Context = createContext<StatusChange | null>(null);

export function useStatusChange(): StatusChange {
  const value = useContext(Context);
  if (!value) throw new Error("outside of StatusChangeProvider");
  return value;
}

function statusForm(fields: {
  projectId: string;
  taskId: string;
  version: number;
  status: string;
}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    form.set(name, String(value));
  }
  return form;
}

/** Sends a status without a form. With `undo` it can be taken back, once it is set. */
export function useSetStatus() {
  const { action, projectOf, remember, offerBack } = useStatusChange();
  return (taskId: string, version: number, status: string, undo?: Undo) => {
    const projectId = projectOf(taskId);
    remember();
    offerBack(undo ? { ...undo, projectId, taskId, status } : null);
    startTransition(() =>
      action(statusForm({ projectId, taskId, version, status })),
    );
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
  const back = useRef<AskedBack>(null);
  useEffect(() => {
    const asked = back.current;
    if (asked?.taskId !== state?.taskId || asked?.status !== state?.status) {
      return;
    }
    back.current = null;
    if (!asked || state?.version === undefined) return;
    const { projectId, taskId, title, text, before } = asked;
    const { version } = state;
    offerUndo({
      text,
      undo: async () => {
        const answer = await setStatusAction(
          null,
          statusForm({ projectId, taskId, version, status: before }),
        );
        return answer?.ok
          ? {
              ok: true,
              message: `„${title}“ hat wieder den Status von vorher.`,
            }
          : { ok: false, message: answer?.message ?? NO_ANSWER };
      },
    });
  }, [state]);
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
        offerBack: (asked) => {
          back.current = asked;
        },
      }}
    >
      {done
        ? closed.notice && (
            <div className="sticky top-(--top-bar) z-10">
              <Notice>{closed.notice}</Notice>
            </div>
          )
        : state &&
          (!state.ok || state.notice) && (
            <div className="sticky top-(--top-bar) z-10">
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
