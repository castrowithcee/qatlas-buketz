import {
  projectBoardPath,
  projectPath,
  projectTablePath,
} from "@/lib/auth/routes";

export type TaskView = {
  title: string;
  path: (workspaceId: string, projectId: string) => string;
};

/** The list stays at the project address, further views get addresses below it. */
export const TASK_VIEWS: readonly TaskView[] = [
  { title: "Liste", path: projectPath },
  { title: "Board", path: projectBoardPath },
  { title: "Tabelle", path: projectTablePath },
];
