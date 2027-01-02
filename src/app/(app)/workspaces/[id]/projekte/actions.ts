"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { projectPath, SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  changeProject,
  createProject,
  getProject,
  type ProjectChange,
} from "@/lib/projects";

export type ProjectState = {
  tone: "info" | "error";
  message: string;
  /** What was entered for a new project, kept in the form after a refusal. */
  entered?: string;
  enteredRole?: string;
  enteredGroup?: string;
  enteredLists?: { statuses: string; "task-types": string };
} | null;

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const CREATE_MESSAGES = {
  not_found: FORBIDDEN,
  forbidden: FORBIDDEN,
  invalid_name: "Der Name ist leer oder länger als 100 Zeichen.",
  unknown_group:
    "Diese Gruppe kannst du nicht mehr wählen. Lade die Seite neu und wähle eine deiner Gruppen oder keine.",
  invalid_role: "Diese Rolle gibt es für Projekte nicht. Wähle eine andere.",
  role_not_assignable:
    "Diese Rolle umfasst Rechte, die du im Projekt nicht vergeben kannst. Wähle eine andere Rolle.",
  invalid_list:
    "Diese Liste gehört nicht mehr dem Workspace. Lade die Seite neu und wähle eine andere.",
} as const;

/** The acting account of the session; without one the visitor is sent to the sign-in. */
async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

export async function createProjectAction(
  _previous: ProjectState,
  form: FormData,
): Promise<ProjectState> {
  const workspaceId = field(form, "workspaceId");
  const entered = field(form, "name");
  const groupId = field(form, "groupId");
  const roleId = field(form, "roleId");
  const lists = {
    statuses: field(form, "statusListId"),
    "task-types": field(form, "typeListId"),
  };
  const result = await createProject(
    await actor(),
    workspaceId,
    entered,
    groupId === "" ? null : { id: groupId, roleId },
    undefined,
    {
      statuses: lists.statuses || undefined,
      "task-types": lists["task-types"] || undefined,
    },
  );
  if (result.status === "created") {
    // Without it the redirect keeps the rendered layout, and the sidebar would miss the project.
    refresh();
    redirect(projectPath(workspaceId, result.project.id));
  }
  return {
    tone: "error",
    message: CREATE_MESSAGES[result.status],
    entered,
    enteredGroup: groupId,
    enteredRole: roleId,
    enteredLists: lists,
  };
}

export type AddedPlace =
  | { status: "created"; id: string; name: string; version: number }
  | { status: "error"; message: string };

/** Without opening it. The sidebar takes the default name, to be renamed in place. */
export async function addProjectAction(
  workspaceId: string,
  name = "Neues Projekt",
): Promise<AddedPlace> {
  const result = await createProject(await actor(), workspaceId, String(name));
  if (result.status !== "created") {
    return { status: "error", message: CREATE_MESSAGES[result.status] };
  }
  refresh();
  const { id, name: given, version } = result.project;
  return { status: "created", id, name: given, version };
}

async function change(
  form: FormData,
  input: Pick<ProjectChange, "name" | "archived">,
  done: string,
): Promise<ProjectState> {
  const who = await actor();
  const projectId = field(form, "projectId");
  const result = await changeProject(who, projectId, {
    ...input,
    version: Number(field(form, "version")),
  });
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: done };
    case "version_conflict": {
      refresh();
      const now = await getProject(who, projectId);
      const stored = now
        ? `Gespeichert ist jetzt der Name „${now.name}“. `
        : "";
      return {
        tone: "error",
        message: `Das Projekt wurde inzwischen geändert. ${stored}Prüfe den Stand und versuche es erneut.`,
      };
    }
    case "invalid_name":
      return { tone: "error", message: CREATE_MESSAGES.invalid_name };
    default:
      return { tone: "error", message: FORBIDDEN };
  }
}

export async function renameProjectAction(
  _previous: ProjectState,
  form: FormData,
): Promise<ProjectState> {
  return change(form, { name: field(form, "name") }, "Name geändert.");
}

export async function archiveProjectAction(
  _previous: ProjectState,
  form: FormData,
): Promise<ProjectState> {
  return change(form, { archived: true }, "Projekt archiviert.");
}

const STATUS_MESSAGES = {
  version_conflict:
    "Das Projekt wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
  invalid_status:
    "Dieser Status ist nicht mehr wählbar. Du siehst den aktuellen Stand, wähle einen anderen.",
  forbidden: `${FORBIDDEN} Du siehst den aktuellen Stand. Wende dich an jemanden, der das Projekt verwaltet.`,
  not_found:
    "Dieses Projekt ist nicht mehr verfügbar. Du siehst den aktuellen Stand.",
} as const;

/** From the overview, by dropping a card or by the menu. Without a status with null. */
export async function setProjectStatusAction(
  projectId: string,
  version: number,
  statusId: string | null,
): Promise<{ tone: "info" | "error"; message: string }> {
  const result = await changeProject(await actor(), String(projectId), {
    version: Number(version),
    statusId: statusId ? String(statusId) : null,
  });
  refresh();
  if (result.status === "changed") {
    return { tone: "info", message: "Status geändert." };
  }
  const refused =
    result.status in STATUS_MESSAGES
      ? (result.status as keyof typeof STATUS_MESSAGES)
      : "forbidden";
  return { tone: "error", message: STATUS_MESSAGES[refused] };
}

export type ProjectPeriod = {
  /** YYYY-MM-DD */
  startDate: string | null;
  targetDate: string | null;
};
export type ProjectPeriodAnswer =
  | { status: "changed"; message: string; version: number }
  | {
      status: "refused";
      message: string;
      /** After a change of others: what is stored. */
      current?: ProjectPeriod & { version: number };
    };

const PERIOD_MESSAGES = {
  ...STATUS_MESSAGES,
  invalid_period: "Der Zieltermin liegt vor dem Beginn.",
  invalid_detail: "Das ist kein gültiges Datum.",
};

/** From the overview, by moving a bar or in the sheet. */
export async function setProjectPeriodAction(
  projectId: string,
  version: number,
  period: Partial<ProjectPeriod>,
): Promise<ProjectPeriodAnswer> {
  const who = await actor();
  const read = (value: string | null | undefined) =>
    value ? String(value) : value === undefined ? undefined : null;
  const result = await changeProject(who, String(projectId), {
    version: Number(version),
    startDate: read(period.startDate),
    targetDate: read(period.targetDate),
  });
  if (result.status === "changed") {
    refresh();
    const { name, version } = result.project;
    return {
      status: "changed",
      message: `Zeitraum von „${name}“ geändert.`,
      version,
    };
  }
  const now =
    result.status === "version_conflict"
      ? await getProject(who, String(projectId))
      : null;
  // An input that cannot be stored says nothing about the page.
  if (!["invalid_period", "invalid_detail"].includes(result.status)) refresh();
  return {
    status: "refused",
    message:
      PERIOD_MESSAGES[
        result.status in PERIOD_MESSAGES
          ? (result.status as keyof typeof PERIOD_MESSAGES)
          : "forbidden"
      ],
    ...(now && {
      current: {
        startDate: now.startDate,
        targetDate: now.targetDate,
        version: now.version,
      },
    }),
  };
}
