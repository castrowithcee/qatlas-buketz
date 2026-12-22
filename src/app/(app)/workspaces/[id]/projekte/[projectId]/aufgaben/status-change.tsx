"use client";

import {
  createContext,
  useActionState,
  useContext,
  type ReactNode,
} from "react";
import { Notice } from "@/app/_ui/form";
import { setStatusAction } from "./actions";

const Context = createContext<((form: FormData) => void) | null>(null);

export function useStatusChange() {
  const action = useContext(Context);
  if (!action) throw new Error("outside of StatusChangeProvider");
  return action;
}

/**
 * The state lives above the groups: a conflict can take the task to another group, and the message
 * would be lost with the old row.
 */
export function StatusChangeProvider({ children }: { children: ReactNode }) {
  const [state, action] = useActionState(setStatusAction, null);
  return (
    <Context value={action}>
      {state && (
        <div className="sticky top-0 z-10">
          <Notice tone="error">{state.message}</Notice>
        </div>
      )}
      {children}
    </Context>
  );
}
