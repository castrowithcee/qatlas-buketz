"use client";

import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  type ReactNode,
} from "react";
import { Notice } from "@/app/_ui/form";
import { setStatusAction, type StatusState } from "./actions";

type StatusChange = {
  state: StatusState;
  /** The action for a visible form. */
  action: (form: FormData) => void;
  pending: boolean;
  projectId: string;
};

const Context = createContext<StatusChange | null>(null);

export function useStatusChange(): StatusChange {
  const value = useContext(Context);
  if (!value) throw new Error("outside of StatusChangeProvider");
  return value;
}

/** Sends a status without a form. */
export function useSetStatus() {
  const { action, projectId } = useStatusChange();
  return (taskId: string, version: number, status: string) => {
    const form = new FormData();
    form.set("projectId", projectId);
    form.set("taskId", taskId);
    form.set("version", String(version));
    form.set("status", status);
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
  projectId: string;
  children: ReactNode;
}) {
  const [state, action, pending] = useActionState(setStatusAction, null);
  return (
    <Context value={{ state, action, pending, projectId }}>
      {state && (!state.ok || state.notice) && (
        <div className="sticky top-0 z-10">
          <Notice tone={state.ok ? "info" : "error"}>{state.message}</Notice>
        </div>
      )}
      {children}
    </Context>
  );
}
