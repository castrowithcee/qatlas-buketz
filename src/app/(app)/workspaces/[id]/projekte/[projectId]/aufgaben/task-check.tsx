"use client";

import { useFormStatus } from "react-dom";
import { CheckButton } from "@/app/_ui/choice";
import type { Color } from "@/lib/catalogs/rules";
import { useStatusChange } from "./status-change";

function Check({
  title,
  done,
  color,
}: {
  title: string;
  done: boolean;
  color?: Color;
}) {
  return (
    <CheckButton
      checked={done}
      color={color}
      aria-label={`Erledigt: ${title}`}
      disabled={useFormStatus().pending}
    />
  );
}

/** The checkbox of a task: a button that sends the other status, so it works everywhere. */
export function TaskCheck({
  taskId,
  version,
  title,
  done,
  color,
  nextStatus,
  projectId,
}: {
  taskId: string;
  version: number;
  title: string;
  done: boolean;
  /** Of the current status. */
  color?: Color;
  nextStatus: string;
  /** Left out it is the one that the surrounding view changes the task in. */
  projectId?: string;
}) {
  const { action, projectOf, remember } = useStatusChange();
  return (
    <form action={action} onSubmit={remember} className="contents">
      <input
        type="hidden"
        name="projectId"
        value={projectId ?? projectOf(taskId)}
      />
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="status" value={nextStatus} />
      <Check title={title} done={done} color={color} />
    </form>
  );
}
