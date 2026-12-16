"use client";

import { useActionState } from "react";
import { Notice } from "../../../../../_ui/form";
import { setStatusAction } from "./actions";

/** The checkbox of a task: a button that sends the other status, so it works everywhere. */
export function TaskCheck({
  taskId,
  version,
  title,
  done,
  nextStatus,
}: {
  taskId: string;
  version: number;
  title: string;
  done: boolean;
  nextStatus: string;
}) {
  const [state, action, pending] = useActionState(setStatusAction, null);
  return (
    <form action={action} className="contents">
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="status" value={nextStatus} />
      <button
        type="submit"
        role="checkbox"
        aria-checked={done}
        aria-label={`Erledigt: ${title}`}
        disabled={pending}
        className="flex shrink-0 items-center justify-center disabled:opacity-60"
      >
        <span
          aria-hidden
          className={`border-fg flex size-5 items-center justify-center rounded border text-sm ${done ? "bg-accent text-accent-fg" : ""}`}
        >
          {done ? "✓" : ""}
        </span>
      </button>
      {state && (
        <div className="order-last basis-full">
          <Notice tone="error">{state.message}</Notice>
        </div>
      )}
    </form>
  );
}
