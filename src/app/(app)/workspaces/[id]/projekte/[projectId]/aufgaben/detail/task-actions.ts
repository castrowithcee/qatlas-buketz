import type { ComponentType } from "react";
import type { MenuItem } from "@/app/_ui/menu";
import { AskParent, AskProject } from "./ask-part";
import { DeleteTask } from "./delete-task";

export type ActionTask = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  version: number;
  title: string;
  canEdit: boolean;
};

export type TaskAction = Pick<MenuItem, "icon" | "danger"> & {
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
    id: "parent",
    label: "Hauptaufgabe ändern",
    icon: "tasks",
    allowed: ({ canEdit }) => canEdit,
    Run: AskParent,
  },
  {
    id: "project",
    label: "Weitere Projekte",
    icon: "projects",
    allowed: ({ canEdit }) => canEdit,
    Run: AskProject,
  },
  {
    id: "delete",
    label: "Löschen",
    icon: "trash",
    danger: true,
    allowed: ({ canEdit }) => canEdit,
    Run: DeleteTask,
  },
];
