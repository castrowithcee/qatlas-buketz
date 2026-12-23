"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { projectPath, SIGN_IN_PATH } from "@/lib/auth/routes";
import type { Color } from "@/lib/catalogs/rules";
import {
  addProjectMember,
  changeProject,
  changeProjectMemberRole,
  createProject,
  findAddCandidate,
  getProject,
  PROJECT_HISTORY_ACCESS,
  PROJECT_LINK_LABEL_MAX_LENGTH,
  PROJECT_LINK_URL_MAX_LENGTH,
  PROJECT_LINKS_MAX,
  PROJECT_SHARING,
  removeProjectMember,
  type AddCandidate,
  type ProjectChange,
  type ProjectDetail,
  type ProjectLink,
  type ProjectRole,
} from "@/lib/projects";

export type ProjectState = {
  tone: "info" | "error";
  message: string;
  /** The name, sharing, history access, responsible group or email address entered, kept in the form after a refusal. */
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
const HISTORY_NOW = {
  editors: "alle ab Bearbeiter",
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
  return { status: "created", ...result.project, version: 1 };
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
      ? (input.name ?? input.sharing ?? input.historyAccess)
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
        ? `Gespeichert ist jetzt der Name „${now.name}“${now.sharing ? `, Aufgaben teilen dürfen ${SHARING_NOW[now.sharing]}` : ""}${now.historyAccess ? `, den Verlauf sehen ${HISTORY_NOW[now.historyAccess]}` : ""}, verantwortlich ist ${now.responsibleGroup ? `die Gruppe „${now.responsibleGroup.name}“` : "keine Gruppe"}. `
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

export async function changeHistoryAccessAction(
  _previous: ProjectState,
  form: FormData,
): Promise<ProjectState> {
  const historyAccess = PROJECT_HISTORY_ACCESS.find(
    (v) => v === field(form, "historyAccess"),
  );
  if (!historyAccess) {
    return { tone: "error", message: "Diese Einstellung gibt es nicht." };
  }
  return change(form, { historyAccess }, "Einstellung gespeichert.");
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

/** The details as the inputs hold them, "" for none. */
export type DetailValues = {
  statusId: string;
  leadId: string;
  startDate: string;
  targetDate: string;
  color: string;
  description: string;
  links: ProjectLink[];
};

export type DetailsState = {
  tone: "info" | "error";
  message: string;
  conflict?: boolean;
  /** What was entered and what the form had been filled with, kept after a refusal. */
  entered?: DetailValues;
  base?: string;
} | null;

const DETAIL_MESSAGES: Record<ProjectDetail, string> = {
  statusId: "Diesen Status kannst du nicht wählen.",
  leadId: "Diese Leitung kannst du nicht wählen.",
  startDate: "Der Beginn ist kein gültiges Datum.",
  targetDate: "Der Zieltermin ist kein gültiges Datum.",
  color: "Diese Farbe gibt es nicht.",
  description: "Die Beschreibung ist zu lang oder enthält ungültige Zeichen.",
  webLinks: `Jeder Link braucht eine Bezeichnung (höchstens ${PROJECT_LINK_LABEL_MAX_LENGTH} Zeichen) und eine Adresse mit http:// oder https:// (höchstens ${PROJECT_LINK_URL_MAX_LENGTH} Zeichen). Höchstens ${PROJECT_LINKS_MAX} Links.`,
};

function readLinks(form: FormData): ProjectLink[] {
  const links: ProjectLink[] = [];
  for (let i = 0; form.has(`linkUrl.${i}`); i++) {
    const link = {
      label: field(form, `linkLabel.${i}`),
      url: field(form, `linkUrl.${i}`),
    };
    // A row left empty is no link.
    if (link.label.trim() || link.url.trim()) links.push(link);
  }
  return links;
}

export async function changeDetailsAction(
  _previous: DetailsState,
  form: FormData,
): Promise<DetailsState> {
  const entered: DetailValues = {
    statusId: field(form, "statusId"),
    leadId: field(form, "leadId"),
    startDate: field(form, "startDate"),
    targetDate: field(form, "targetDate"),
    color: field(form, "color"),
    description: field(form, "description").replace(/\r\n?/g, "\n"),
    links: readLinks(form),
  };
  const result = await changeProject(await actor(), field(form, "projectId"), {
    version: Number(field(form, "version")),
    statusId: entered.statusId || null,
    leadId: entered.leadId || null,
    startDate: entered.startDate || null,
    targetDate: entered.targetDate || null,
    color: (entered.color || null) as Color | null,
    description: entered.description,
    webLinks: entered.links,
  });
  const refused = (message: string, conflict?: boolean): DetailsState => ({
    tone: "error",
    message,
    conflict,
    entered,
    base: field(form, "base"),
  });
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Angaben gespeichert." };
    case "version_conflict":
      refresh();
      return refused(
        "Das Projekt wurde inzwischen geändert. Deine Änderungen stehen noch im Formular, alles andere zeigt den gespeicherten Stand. Prüfe die Angaben und speichere erneut.",
        true,
      );
    case "invalid_status":
      refresh();
      return refused(
        "Diesen Status kannst du nicht mehr wählen. Wähle einen anderen oder keinen.",
      );
    case "invalid_lead":
      refresh();
      return refused(
        "Diese Person ist kein Projektmitglied mehr. Wähle eine andere Leitung oder keine.",
      );
    case "invalid_period":
      return refused("Der Zieltermin liegt vor dem Beginn.");
    case "invalid_detail":
      return refused(DETAIL_MESSAGES[result.field]);
    default:
      return refused(FORBIDDEN);
  }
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
