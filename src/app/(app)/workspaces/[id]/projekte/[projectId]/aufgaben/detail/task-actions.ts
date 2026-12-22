import type { ComponentType } from "react";
import { DeleteTask } from "./delete-task";

export type ActionTask = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  version: number;
  title: string;
  canEdit: boolean;
};

export type TaskAction = {
  id: string;
  label: string;
  /** Only decides what is offered; the domain operation behind the action checks itself. */
  allowed: (task: ActionTask) => boolean;
  /** A client component, mounted once the entry is chosen, for example a sheet that confirms. */
  Run: ComponentType<ActionTask & { onClose: () => void }>;
};

/** The entries of the menu "Aktionen" of a task. */
export const TASK_ACTIONS: readonly TaskAction[] = [
  {
    id: "delete",
    label: "Löschen",
    allowed: ({ canEdit }) => canEdit,
    Run: DeleteTask,
  },
];
