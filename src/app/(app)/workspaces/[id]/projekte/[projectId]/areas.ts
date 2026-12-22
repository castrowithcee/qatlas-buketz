import {
  projectDocumentationPath,
  projectPath,
  projectSettingsPath,
} from "@/lib/auth/routes";

export type ProjectArea = {
  title: string;
  path: (workspaceId: string, projectId: string) => string;
};

/** The first area is the project address itself and owns everything no other area claims. */
export const PROJECT_AREAS: readonly ProjectArea[] = [
  { title: "Aufgaben", path: projectPath },
  { title: "Dokumentation", path: projectDocumentationPath },
  { title: "Einstellungen", path: projectSettingsPath },
];
