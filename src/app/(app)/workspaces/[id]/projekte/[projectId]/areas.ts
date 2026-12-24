import type { IconName } from "@/app/_ui/icons";
import {
  filesPath,
  placeBoardsPath,
  projectDocumentationPath,
  projectPath,
  projectSettingsPath,
} from "@/lib/auth/routes";

export type ProjectArea = {
  title: string;
  /** The area is a sign at the right edge of the tabs. */
  icon?: IconName;
  path: (workspaceId: string, projectId: string) => string;
};

/** The first area is the project address itself and owns everything no other area claims. */
export const PROJECT_AREAS: readonly ProjectArea[] = [
  { title: "Aufgaben", path: projectPath },
  { title: "Dokumentation", path: projectDocumentationPath },
  {
    title: "Boards",
    path: (workspaceId, id) =>
      placeBoardsPath(workspaceId, { kind: "project", id }),
  },
  {
    title: "Dateien",
    path: (workspaceId, id) => filesPath(workspaceId, { kind: "project", id }),
  },
  { title: "Einstellungen", path: projectSettingsPath, icon: "settings" },
];
