import { offerUndo } from "@/app/_ui/undo";
import type { TaskDate } from "@/lib/tasks/rules";
import { moveDeadlineAction, type DeadlineAnswer } from "./deadline-actions";
import { NO_ANSWER } from "./detail/use-send";

/** Requests of the views that change a deadline, for client components. */

export type TaskAddress = {
  workspaceId: string;
  projectId: string;
  taskId: string;
};

function request(fields: Record<string, string>): Promise<DeadlineAnswer> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return moveDeadlineAction(null, form).catch(() => ({
    status: "refused",
    message: NO_ANSWER,
  }));
}

/** Sets the deadline from before, unless the task was changed since. For the undo of offerUndo. */
export async function takeBack(
  undo: string | { version: number; deadline: TaskDate | null },
  address: TaskAddress,
) {
  const { status, message } = await request({
    ...address,
    undo: typeof undo === "string" ? undo : JSON.stringify(undo),
  });
  return { ok: status === "moved", message };
}

/** Moves the deadline to the day, null removes it, and offers to take that back. */
export async function moveDeadline(
  address: TaskAddress,
  version: number,
  day: string | null,
): Promise<DeadlineAnswer> {
  const answer = await request({
    ...address,
    version: String(version),
    day: day ?? "",
  });
  if (answer.status === "moved" && answer.undo) {
    const { undo } = answer;
    offerUndo({ text: answer.message, undo: () => takeBack(undo, address) });
  }
  return answer;
}
