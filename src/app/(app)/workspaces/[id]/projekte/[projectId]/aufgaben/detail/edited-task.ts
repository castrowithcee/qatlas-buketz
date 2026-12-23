import { taskKey } from "@/app/_ui/use-save";
import { valuesOfControl, type Control, type Values } from "../values";
import type { TaskContext } from "./context";

/** What a client component needs to change some values of a task. */
export type EditedTask = {
  accountId: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  version: number;
  /** Those of the controls it was made for. */
  values: Values;
};

export const editedTask = (
  { actor, workspaceId, projectId, task, values }: TaskContext,
  controls: Control[],
): EditedTask => ({
  accountId: actor.accountId,
  workspaceId,
  projectId,
  taskId: task.id,
  version: task.version,
  values: Object.assign(
    {},
    ...controls.map((control) => valuesOfControl(control, values)),
  ),
});

/** The key of one value for `useSave`. */
export const saveKey = (
  {
    accountId,
    projectId,
    taskId,
  }: Pick<EditedTask, "accountId" | "projectId" | "taskId">,
  name: string,
) => taskKey(accountId, projectId, taskId) + name;
