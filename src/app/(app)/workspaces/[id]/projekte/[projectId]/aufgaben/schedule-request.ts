import { offerUndo } from "@/app/_ui/undo";
import type { ScheduleDates, ScheduleRule } from "@/lib/tasks/schedule";
import type { TaskAddress } from "./deadline-move";
import { NO_ANSWER } from "./detail/use-send";
import {
  linkTasksAction,
  rescheduleAction,
  type LinkAnswer,
  type ScheduleAnswer,
} from "./schedule-actions";

/** Requests of the Gantt chart, for client components. */

function formOf(fields: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

const reschedule = (
  address: TaskAddress,
  change: string,
): Promise<ScheduleAnswer> =>
  rescheduleAction(null, formOf({ ...address, change })).catch(() => ({
    status: "refused",
    message: NO_ANSWER,
  }));

/** Changes the dates by the rule, and offers to take that back. */
export async function changeDates(
  address: TaskAddress,
  change: Partial<ScheduleDates> & {
    version: number;
    rule: ScheduleRule;
    skipWeekends: boolean;
  },
): Promise<ScheduleAnswer> {
  const answer = await reschedule(address, JSON.stringify(change));
  if (answer.status === "moved" && answer.undo) {
    const { undo } = answer;
    offerUndo({
      text: answer.message,
      undo: async () => {
        const { status, message } = await reschedule(address, undo);
        return { ok: status === "moved", message };
      },
    });
  }
  return answer;
}

const link = (
  address: TaskAddress,
  blockerId: string,
  intent: "add" | "remove",
): Promise<LinkAnswer> =>
  linkTasksAction(null, formOf({ ...address, blockerId, intent })).catch(
    () => ({ status: "refused", message: NO_ANSWER }),
  );

/** Lets the task wait for the other one or no longer, and offers to take that back. */
export async function changeLink(
  address: TaskAddress,
  blockerId: string,
  isAdded: boolean,
): Promise<LinkAnswer> {
  const answer = await link(address, blockerId, isAdded ? "add" : "remove");
  if (answer.status === "changed") {
    offerUndo({
      text: answer.message,
      undo: async () => {
        const back = await link(address, blockerId, isAdded ? "remove" : "add");
        return { ok: back.status === "changed", message: back.message };
      },
    });
  }
  return answer;
}
