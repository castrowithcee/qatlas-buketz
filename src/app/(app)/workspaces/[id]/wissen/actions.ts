"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type {
  MemberState,
  PrepareMemberState,
} from "@/app/_ui/place-member-forms";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH, teamspacePath } from "@/lib/auth/routes";
import {
  addTeamspaceMember,
  changeTeamspace,
  changeTeamspaceMemberRole,
  createTeamspace,
  findTeamspaceCandidate,
  getTeamspace,
  removeTeamspaceMember,
  TEAMSPACE_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH,
  type TeamspaceChange,
} from "@/lib/teamspaces";

import type { AddedPlace } from "../projekte/actions";

export type TeamspaceState = {
  tone: "info" | "error";
  message: string;
  /** What was entered, kept in the form after a refusal. */
  entered?: { name: string; description: string };
} | null;

const field = (form: FormData, name: string) => String(form.get(name) ?? "");
// A browser sends the line breaks of a textarea as CRLF.
const text = (form: FormData, name: string) =>
  field(form, name).replace(/\r\n/g, "\n");

const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const INVALID = {
  invalid_name: `Der Name ist leer oder länger als ${TEAMSPACE_NAME_MAX_LENGTH} Zeichen.`,
  invalid_description: `Die Beschreibung ist länger als ${TEAMSPACE_DESCRIPTION_MAX_LENGTH} Zeichen.`,
};

/** The acting account of the session; without one the visitor is sent to the sign-in. */
async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

export async function createTeamspaceAction(
  _previous: TeamspaceState,
  form: FormData,
): Promise<TeamspaceState> {
  const workspaceId = field(form, "workspaceId");
  const entered = {
    name: field(form, "name"),
    description: text(form, "description"),
  };
  const result = await createTeamspace(await actor(), workspaceId, entered);
  if (result.status === "created") {
    refresh();
    redirect(teamspacePath(workspaceId, result.teamspace.id));
  }
  const message =
    result.status === "invalid_name" || result.status === "invalid_description"
      ? INVALID[result.status]
      : FORBIDDEN;
  return { tone: "error", message, entered };
}

/** From the sidebar: under a default name, to be renamed in place. */
export async function addTeamspaceAction(
  workspaceId: string,
): Promise<AddedPlace> {
  const result = await createTeamspace(await actor(), workspaceId, {
    name: "Neuer Teamspace",
  });
  if (result.status !== "created") {
    return { status: "error", message: FORBIDDEN };
  }
  refresh();
  const { id, name, version } = result.teamspace;
  return { status: "created", id, name, version };
}

async function change(
  form: FormData,
  input: Omit<TeamspaceChange, "version">,
  done: string,
): Promise<TeamspaceState> {
  const who = await actor();
  const teamspaceId = field(form, "teamspaceId");
  const entered =
    input.name === undefined
      ? undefined
      : { name: input.name, description: input.description ?? "" };
  const result = await changeTeamspace(who, teamspaceId, {
    ...input,
    version: Number(field(form, "version")),
  });
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: done };
    case "version_conflict": {
      refresh();
      const now = await getTeamspace(who, teamspaceId);
      return {
        tone: "error",
        message:
          "Der Teamspace wurde inzwischen geändert. " +
          (now
            ? `Gespeichert ist jetzt der Name „${now.name}“ mit ${now.description === "" ? "keiner Beschreibung" : `der Beschreibung „${now.description}“`}. `
            : "") +
          "Prüfe den Stand und versuche es erneut.",
        entered,
      };
    }
    case "invalid_name":
    case "invalid_description":
      return { tone: "error", message: INVALID[result.status], entered };
    default:
      return { tone: "error", message: FORBIDDEN, entered };
  }
}

export async function changeTeamspaceAction(
  _previous: TeamspaceState,
  form: FormData,
): Promise<TeamspaceState> {
  return change(
    form,
    { name: field(form, "name"), description: text(form, "description") },
    "Gespeichert.",
  );
}

/** The name alone; the form of the settings page would empty the description. */
export async function renameTeamspaceAction(
  _previous: TeamspaceState,
  form: FormData,
): Promise<TeamspaceState> {
  return change(form, { name: field(form, "name") }, "Name geändert.");
}

export async function archiveTeamspaceAction(
  _previous: TeamspaceState,
  form: FormData,
): Promise<TeamspaceState> {
  const archived = field(form, "archived") === "true";
  return change(
    form,
    { archived },
    archived ? "Teamspace archiviert." : "Teamspace zurückgeholt.",
  );
}

const ADD_MESSAGES = {
  forbidden: FORBIDDEN,
  invalid_email: "Die E-Mail-Adresse ist ungültig.",
  not_workspace_member:
    "Dieses Konto ist kein Mitglied des Workspace und lässt sich deshalb nicht hinzufügen.",
  already_member: "Die Person ist schon Mitglied des Teamspace.",
  invalid_role: "Diese Rolle gibt es für Teamspaces nicht.",
} as const;

/** Step one of adding: shows who would get access, writes nothing. */
export async function prepareTeamspaceMemberAction(
  _previous: PrepareMemberState,
  form: FormData,
): Promise<PrepareMemberState> {
  const entered = field(form, "email");
  const result = await findTeamspaceCandidate(
    await actor(),
    field(form, "teamspaceId"),
    entered,
  );
  if (result.status !== "ok") {
    return { tone: "error", message: ADD_MESSAGES[result.status], entered };
  }
  const { candidate, roles } = result;
  return {
    tone: "confirm",
    message:
      `${candidate.name} <${candidate.email}> erhält Zugriff auf diesen Teamspace.` +
      (candidate.external
        ? " Achtung: Das Konto ist ein Gast und damit extern."
        : ""),
    candidate,
    roles,
  };
}

/** Step two: the confirmed addition. */
export async function addTeamspaceMemberAction(
  _previous: MemberState,
  form: FormData,
): Promise<MemberState> {
  const roleId = field(form, "roleId");
  const result = await addTeamspaceMember(
    await actor(),
    field(form, "teamspaceId"),
    { userId: field(form, "userId"), roleId },
  );
  if (result.status === "added") {
    refresh();
    return { tone: "info", message: "Mitglied hinzugefügt." };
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
  unknown_member: "Die Person ist kein Mitglied des Teamspace.",
  last_manager:
    "Die letzte Person, die den Teamspace verwalten darf, bleibt Mitglied und behält ihre Rolle.",
} as const;

export async function changeTeamspaceRoleAction(
  _previous: MemberState,
  form: FormData,
): Promise<MemberState> {
  const roleId = field(form, "roleId");
  const result = await changeTeamspaceMemberRole(
    await actor(),
    field(form, "teamspaceId"),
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

export async function removeTeamspaceMemberAction(
  _previous: MemberState,
  form: FormData,
): Promise<MemberState> {
  const result = await removeTeamspaceMember(
    await actor(),
    field(form, "teamspaceId"),
    field(form, "userId"),
  );
  if (result.status === "removed") {
    refresh();
    return { tone: "info", message: "Mitglied entfernt." };
  }
  if (result.status === "changed") return null;
  return { tone: "error", message: CHANGE_MESSAGES[result.status] };
}
