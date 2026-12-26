import { offerUndo } from "@/app/_ui/undo";
import { NO_ANSWER } from "./[projectId]/aufgaben/detail/use-send";
import {
  setProjectPeriodAction,
  type ProjectPeriod,
  type ProjectPeriodAnswer,
} from "./actions";

const send = (id: string, version: number, period: Partial<ProjectPeriod>) =>
  setProjectPeriodAction(id, version, period).catch(
    (): ProjectPeriodAnswer => ({ status: "refused", message: NO_ANSWER }),
  );

/** Changes when a project begins and ends, and offers to take that back. `before` is what it replaces. */
export async function changePeriod(
  { id, version }: { id: string; version: number },
  before: ProjectPeriod,
  period: Partial<ProjectPeriod>,
): Promise<ProjectPeriodAnswer> {
  const answer = await send(id, version, period);
  if (answer.status === "changed") {
    offerUndo({
      text: answer.message,
      undo: async () => {
        const { status, message } = await send(id, answer.version, {
          startDate: before.startDate,
          targetDate: before.targetDate,
        });
        return { ok: status === "changed", message };
      },
    });
  }
  return answer;
}
