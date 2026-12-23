"use client";

import { useFormStatus } from "react-dom";
import { CheckButton } from "@/app/_ui/choice";
import { useStatusChange } from "./status-change";

function Check({ title, done }: { title: string; done: boolean }) {
  return (
    <CheckButton
      checked={done}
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
  nextStatus,
}: {
  taskId: string;
  version: number;
  title: string;
  done: boolean;
  nextStatus: string;
}) {
  const { action, projectOf, remember } = useStatusChange();
  return (
    <form action={action} onSubmit={remember} className="contents">
      <input type="hidden" name="projectId" value={projectOf(taskId)} />
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="status" value={nextStatus} />
      <Check title={title} done={done} />
    </form>
  );
}
