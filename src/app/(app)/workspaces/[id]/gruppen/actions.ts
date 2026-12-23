"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH, workspaceGroupsPath } from "@/lib/auth/routes";
import {
  addGroupMember,
  changeGroup,
  changeGroupLead,
  createGroup,
  deleteGroup,
  getGroup,
  GROUP_DESCRIPTION_MAX_LENGTH,
  GROUP_NAME_MAX_LENGTH,
  removeGroupMember,
} from "@/lib/groups";

export type GroupState = {
  tone: "info" | "error";
  message: string;
  /** Kept in the form after a refusal, after a conflict with the version the message showed. */
  entered?: { name: string; description: string; version?: number };
} | null;

const field = (form: FormData, name: string) => String(form.get(name) ?? "");
// A browser sends the line breaks of a textarea as CRLF.
const text = (form: FormData, name: string) =>
  field(form, name).replace(/\r\n/g, "\n");

const DENIED = {
  not_found: "Diese Gruppe oder diesen Workspace gibt es nicht mehr.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required:
    "Für die Verwaltung von Gruppen ist die Zwei-Faktor-Anmeldung Pflicht.",
} as const;

const INVALID = {
  invalid_name: `Der Name ist leer oder länger als ${GROUP_NAME_MAX_LENGTH} Zeichen.`,
  invalid_description: `Die Beschreibung ist länger als ${GROUP_DESCRIPTION_MAX_LENGTH} Zeichen.`,
};

/** The acting account of the session; without one the visitor is sent to the sign-in. */
async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

export async function createGroupAction(
  _previous: GroupState,
  form: FormData,
): Promise<GroupState> {
  const entered = {
    name: field(form, "name"),
    description: text(form, "description"),
  };
  const result = await createGroup(
    await actor(),
    field(form, "workspaceId"),
    entered,
  );
  if (result.status === "created") {
    refresh();
    return { tone: "info", message: `Gruppe „${result.group.name}“ angelegt.` };
  }
  const message =
    result.status === "invalid_name" || result.status === "invalid_description"
      ? INVALID[result.status]
      : DENIED[result.status];
  return { tone: "error", message, entered };
}

export async function changeGroupAction(
  _previous: GroupState,
  form: FormData,
): Promise<GroupState> {
  const who = await actor();
  const workspaceId = field(form, "workspaceId");
  const groupId = field(form, "groupId");
  const entered = {
    name: field(form, "name"),
    description: text(form, "description"),
  };
  const result = await changeGroup(who, workspaceId, groupId, {
    ...entered,
    version: Number(field(form, "version")),
  });
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "version_conflict": {
      refresh();
      const now = await getGroup(who, workspaceId, groupId);
      return {
        tone: "error",
        message:
          "Die Gruppe wurde inzwischen geändert. " +
          (now
            ? `Gespeichert ist jetzt der Name „${now.name}“ mit ${now.description === "" ? "keiner Beschreibung" : `der Beschreibung „${now.description}“`}. `
            : "") +
          "Prüfe den Stand und speichere erneut.",
        entered: {
          ...entered,
          version: now?.version ?? result.currentVersion,
        },
      };
    }
    case "invalid_name":
    case "invalid_description":
      return { tone: "error", message: INVALID[result.status], entered };
    default:
      return { tone: "error", message: DENIED[result.status], entered };
  }
}

export async function deleteGroupAction(
  _previous: GroupState,
  form: FormData,
): Promise<GroupState> {
  const workspaceId = field(form, "workspaceId");
  const result = await deleteGroup(
    await actor(),
    workspaceId,
    field(form, "groupId"),
    Number(field(form, "version")),
  );
  switch (result.status) {
    case "deleted":
      refresh();
      redirect(workspaceGroupsPath(workspaceId));
    case "version_conflict":
      refresh();
      return {
        tone: "error",
        message:
          "Die Gruppe wurde inzwischen geändert. Prüfe den aktuellen Stand und bestätige das Löschen erneut.",
      };
    case "last_manager":
      return {
        tone: "error",
        message:
          "Die Gruppe lässt sich nicht löschen, weil irgendwo nur sie das Verwaltungsrecht gibt. Gib dort zuerst einer anderen Person oder Gruppe die Rolle Verwalter.",
      };
    default:
      return { tone: "error", message: DENIED[result.status] };
  }
}

const ADD_MESSAGES = {
  ...DENIED,
  group_not_assignable:
    "Diese Gruppe gibt Rechte, die du selbst nicht vergeben darfst. Ein Owner kann die Person aufnehmen.",
  not_workspace_member: "Die Person ist kein Mitglied des Workspace.",
  already_member: "Die Person ist schon Mitglied der Gruppe.",
} as const;

export async function addGroupMemberAction(
  _previous: GroupState,
  form: FormData,
): Promise<GroupState> {
  const result = await addGroupMember(
    await actor(),
    field(form, "workspaceId"),
    field(form, "groupId"),
    field(form, "userId"),
  );
  if (result.status === "added") {
    refresh();
    return { tone: "info", message: "Mitglied aufgenommen." };
  }
  return { tone: "error", message: ADD_MESSAGES[result.status] };
}

const REMOVE_MESSAGES = {
  ...DENIED,
  unknown_member: "Die Person ist kein Mitglied der Gruppe mehr.",
  last_manager:
    "Die Person bleibt in der Gruppe, weil sie irgendwo über diese Gruppe als letzte das Verwaltungsrecht hat. Gib dort zuerst einer anderen Person oder Gruppe die Rolle Verwalter.",
} as const;

export async function removeGroupMemberAction(
  _previous: GroupState,
  form: FormData,
): Promise<GroupState> {
  const result = await removeGroupMember(
    await actor(),
    field(form, "workspaceId"),
    field(form, "groupId"),
    field(form, "userId"),
  );
  if (result.status === "removed") {
    refresh();
    return { tone: "info", message: "Mitglied entfernt." };
  }
  return { tone: "error", message: REMOVE_MESSAGES[result.status] };
}

const LEAD_MESSAGES = {
  not_found: `${DENIED.not_found} Lade die Seite neu.`,
  forbidden: `${DENIED.forbidden} Bitte einen Owner darum.`,
  totp_required: `${DENIED.totp_required} Richte sie in deinem Konto ein.`,
  group_not_assignable:
    "Die Leitung dieser Gruppe gibt Rechte, die du selbst nicht vergeben darfst. Ein Owner kann sie geben.",
  unknown_member:
    "Die Person ist kein Mitglied der Gruppe mehr. Lade die Seite neu und prüfe den Stand.",
  last_manager:
    "Die Person behält die Leitung, weil irgendwo nur durch sie jemand das Verwaltungsrecht hat. Gib dort zuerst einer anderen Person oder Gruppe die Rolle Verwalter.",
} as const;

export async function changeGroupLeadAction(
  _previous: GroupState,
  form: FormData,
): Promise<GroupState> {
  const lead = field(form, "lead") === "true";
  const result = await changeGroupLead(
    await actor(),
    field(form, "workspaceId"),
    field(form, "groupId"),
    field(form, "userId"),
    lead,
  );
  if (result.status === "changed") {
    refresh();
    return {
      tone: "info",
      message: lead ? "Leitung gegeben." : "Leitung beendet.",
    };
  }
  return { tone: "error", message: LEAD_MESSAGES[result.status] };
}
