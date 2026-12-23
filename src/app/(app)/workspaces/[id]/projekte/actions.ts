"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { projectPath, SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  addProjectMember,
  changeProject,
  changeProjectMemberRole,
  createProject,
  findAddCandidate,
  getProject,
  PROJECT_SHARING,
  removeProjectMember,
  type AddCandidate,
  type ProjectChange,
  type ProjectRole,
} from "@/lib/projects";

export type ProjectState = {
  tone: "info" | "error";
  message: string;
  /** The name, sharing, responsible group or email address entered, kept in the form after a refusal. */
  entered?: string;
  enteredRole?: string;
  enteredGroup?: string;
} | null;
export type PrepareState =
  | ProjectState
  | {
      tone: "confirm";
      message: string;
      candidate: AddCandidate;
      roles: ProjectRole[];
    };

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const CREATE_MESSAGES = {
  forbidden: FORBIDDEN,
  invalid_name: "Der Name ist leer oder länger als 100 Zeichen.",
  unknown_group:
    "Diese Gruppe kannst du nicht mehr wählen. Lade die Seite neu und wähle eine deiner Gruppen oder keine.",
  invalid_role: "Diese Rolle gibt es für Projekte nicht. Wähle eine andere.",
  role_not_assignable:
    "Diese Rolle umfasst Rechte, die du im Projekt nicht vergeben kannst. Wähle eine andere Rolle.",
} as const;
const RESPONSIBLE_MESSAGES = {
  unknown_group:
    "Diese Gruppe hat hier keine Rolle mehr. Lade die Seite neu und wähle erneut.",
  role_not_assignable:
    "Dafür brauchst du alle Rechte, die die Leitung und die Rolle der Gruppe hier haben. Wähle eine andere Gruppe oder bitte einen Owner darum.",
  last_manager:
    "Ohne die Leitung der bisherigen Gruppe hätte das Projekt niemanden mit Verwaltungsrecht. Gib zuerst einer anderen Person oder Gruppe die Rolle Verwalter.",
} as const;
const SHARING_NOW = {
  editors: "alle, die Aufgaben bearbeiten",
  managers: "nur Verwalter",
};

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
  const result = await createProject(
    await actor(),
    workspaceId,
    entered,
    groupId === "" ? null : { id: groupId, roleId },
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
  };
}

async function change(
  form: FormData,
  input: Omit<ProjectChange, "version">,
  done: string,
): Promise<ProjectState> {
  const who = await actor();
  const projectId = field(form, "projectId");
  const entered =
    input.responsibleGroupId === undefined
      ? (input.name ?? input.sharing)
      : (input.responsibleGroupId ?? "");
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
        ? `Gespeichert ist jetzt der Name „${now.name}“${now.sharing ? `, Aufgaben teilen dürfen ${SHARING_NOW[now.sharing]}` : ""}, verantwortlich ist ${now.responsibleGroup ? `die Gruppe „${now.responsibleGroup.name}“` : "keine Gruppe"}. `
        : "";
      return {
        tone: "error",
        message: `Das Projekt wurde inzwischen geändert. ${stored}Prüfe den Stand und versuche es erneut.`,
        entered,
      };
    }
    case "invalid_name":
      return {
        tone: "error",
        message: "Der Name ist leer oder länger als 100 Zeichen.",
        entered,
      };
    case "unknown_group":
    case "role_not_assignable":
    case "last_manager":
      return {
        tone: "error",
        message: RESPONSIBLE_MESSAGES[result.status],
        entered,
      };
    default:
      return { tone: "error", message: FORBIDDEN, entered };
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

export async function changeSharingAction(
  _previous: ProjectState,
  form: FormData,
): Promise<ProjectState> {
  const sharing = PROJECT_SHARING.find((v) => v === field(form, "sharing"));
  if (!sharing) {
    return { tone: "error", message: "Diese Einstellung gibt es nicht." };
  }
  return change(form, { sharing }, "Einstellung gespeichert.");
}

export async function changeResponsibleGroupAction(
  _previous: ProjectState,
  form: FormData,
): Promise<ProjectState> {
  return change(
    form,
    { responsibleGroupId: field(form, "responsibleGroupId") || null },
    "Einstellung gespeichert.",
  );
}

const ADD_MESSAGES = {
  forbidden: FORBIDDEN,
  invalid_email: "Die E-Mail-Adresse ist ungültig.",
  not_workspace_member:
    "Dieses Konto ist kein Mitglied des Workspace und lässt sich deshalb nicht hinzufügen.",
  already_member: "Die Person ist schon Projektmitglied.",
  invalid_role: "Diese Rolle gibt es für Projekte nicht.",
} as const;

/** Step one of adding: shows who would get access, writes nothing. */
export async function prepareMemberAction(
  _previous: PrepareState,
  form: FormData,
): Promise<PrepareState> {
  const entered = field(form, "email");
  const result = await findAddCandidate(
    await actor(),
    field(form, "projectId"),
    entered,
  );
  if (result.status !== "ok") {
    return { tone: "error", message: ADD_MESSAGES[result.status], entered };
  }
  const { candidate, roles } = result;
  return {
    tone: "confirm",
    message:
      `${candidate.name} <${candidate.email}> erhält Zugriff auf dieses Projekt.` +
      (candidate.external
        ? " Achtung: Das Konto ist ein Gast und damit extern."
        : ""),
    candidate,
    roles,
  };
}

/** Step two: the confirmed addition. */
export async function addMemberAction(
  _previous: ProjectState,
  form: FormData,
): Promise<ProjectState> {
  const roleId = field(form, "roleId");
  const result = await addProjectMember(
    await actor(),
    field(form, "projectId"),
    {
      userId: field(form, "userId"),
      roleId,
    },
  );
  if (result.status === "added") {
    refresh();
    return { tone: "info", message: "Projektmitglied hinzugefügt." };
  }
  return {
    tone: "error",
    message: ADD_MESSAGES[result.status],
    enteredRole: roleId,
  };
}

const CHANGE_MESSAGES = {
  forbidden: FORBIDDEN,
  invalid_role: ADD_MESSAGES.invalid_role,
  unknown_member: "Die Person ist kein Projektmitglied.",
  last_manager:
    "Die letzte Person, die das Projekt verwalten darf, bleibt Mitglied und behält ihre Rolle.",
} as const;

export async function changeRoleAction(
  _previous: ProjectState,
  form: FormData,
): Promise<ProjectState> {
  const roleId = field(form, "roleId");
  const result = await changeProjectMemberRole(
    await actor(),
    field(form, "projectId"),
    field(form, "userId"),
    roleId,
  );
  if (result.status === "changed") {
    refresh();
    return { tone: "info", message: "Rolle geändert." };
  }
  if (result.status === "removed") return null;
  return {
    tone: "error",
    message: CHANGE_MESSAGES[result.status],
    enteredRole: roleId,
  };
}

export async function removeMemberAction(
  _previous: ProjectState,
  form: FormData,
): Promise<ProjectState> {
  const result = await removeProjectMember(
    await actor(),
    field(form, "projectId"),
    field(form, "userId"),
  );
  if (result.status === "removed") {
    refresh();
    return { tone: "info", message: "Projektmitglied entfernt." };
  }
  if (result.status === "changed") return null;
  return { tone: "error", message: CHANGE_MESSAGES[result.status] };
}
