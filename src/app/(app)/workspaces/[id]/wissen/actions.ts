"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH, teamspacePath } from "@/lib/auth/routes";
import {
  changeTeamspace,
  createTeamspace,
  getTeamspace,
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
  input: Pick<TeamspaceChange, "name" | "archived">,
  done: string,
): Promise<TeamspaceState> {
  const who = await actor();
  const teamspaceId = field(form, "teamspaceId");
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
          (now ? `Gespeichert ist jetzt der Name „${now.name}“. ` : "") +
          "Prüfe den Stand und versuche es erneut.",
      };
    }
    case "invalid_name":
      return { tone: "error", message: INVALID.invalid_name };
    default:
      return { tone: "error", message: FORBIDDEN };
  }
}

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
