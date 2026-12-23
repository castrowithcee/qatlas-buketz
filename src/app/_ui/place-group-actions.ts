"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  addPlaceGroup,
  changePlaceGroupRole,
  listGroupCandidates,
  listPlaceGroups,
  removePlaceGroup,
} from "@/lib/groups";
import type { PlaceRole } from "@/lib/places";

// The group actions of every kind of place. The hidden inputs name the place, and the operations
// treat an id of another kind as unknown.

export type PlaceGroupState = {
  tone: "info" | "error";
  message: string;
  /** What was chosen, kept in the form after a refusal. */
  enteredGroup?: string;
  enteredRole?: string;
  /** The version of the group's role that the message was written for. */
  version?: number;
} | null;
export type PreparePlaceGroupState =
  | PlaceGroupState
  | { tone: "confirm"; message: string; groupId: string; roles: PlaceRole[] };

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

const place = (form: FormData) =>
  form.has("projectId")
    ? (["project", field(form, "projectId")] as const)
    : (["teamspace", field(form, "teamspaceId")] as const);

const MESSAGES = {
  forbidden: "Dafür fehlt dir die Berechtigung.",
  invalid_role: "Diese Rolle gibt es hier nicht. Wähle eine andere.",
  role_not_assignable:
    "Diese Rolle umfasst Rechte, die du hier selbst nicht hast. Wähle eine andere Rolle oder bitte einen Owner darum.",
  unknown_group:
    "Diese Gruppe gibt es hier nicht mehr. Lade die Seite neu und prüfe den Stand.",
  already_added:
    "Die Gruppe hat hier schon eine Rolle. Ändere sie in der Liste der Gruppen.",
  last_manager:
    "Nur über diese Gruppe hat hier jemand das Verwaltungsrecht. Gib zuerst einer anderen Person oder Gruppe die Rolle Verwalter.",
  version_conflict:
    "Die Rolle der Gruppe wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
} as const;

async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

function refusal(
  status: keyof typeof MESSAGES,
  entered?: Partial<NonNullable<PlaceGroupState>>,
): NonNullable<PlaceGroupState> {
  // Only a changed entry is read again: a missing one would take its notice with it.
  if (status === "version_conflict") refresh();
  return { tone: "error", message: MESSAGES[status], ...entered };
}

const people = (count: number) =>
  count === 1 ? "1 Person erhält" : `${count} Personen erhalten`;

/** Step one of adding: shows how many get access, writes nothing. */
export async function preparePlaceGroupAction(
  _previous: PreparePlaceGroupState,
  form: FormData,
): Promise<PreparePlaceGroupState> {
  const [kind, placeId] = place(form);
  const who = await actor();
  const candidates = await listGroupCandidates(kind, who, placeId);
  const list = await listPlaceGroups(kind, who, placeId, {
    limit: 1,
    after: null,
  });
  const enteredGroup = field(form, "groupId");
  if (!candidates || list.status !== "ok") {
    return refusal("forbidden", { enteredGroup });
  }
  const group = candidates.find(({ id }) => id === enteredGroup);
  if (!group) return refusal("unknown_group", { enteredGroup });
  const { memberCount, externalCount } = group;
  return {
    tone: "confirm",
    message:
      memberCount === 0
        ? `Die Gruppe „${group.name}“ hat noch keine Mitglieder. Wer später dazukommt, erhält Zugriff.`
        : `${people(memberCount)} über die Gruppe „${group.name}“ Zugriff, davon ${externalCount === 0 ? "keine extern" : `${externalCount} extern`}.`,
    groupId: group.id,
    roles: list.roles,
  };
}

/** Step two: the confirmed addition. */
export async function addPlaceGroupAction(
  _previous: PlaceGroupState,
  form: FormData,
): Promise<PlaceGroupState> {
  const [kind, placeId] = place(form);
  const roleId = field(form, "roleId");
  const result = await addPlaceGroup(kind, await actor(), placeId, {
    groupId: field(form, "groupId"),
    roleId,
  });
  if (result.status !== "added") {
    return refusal(result.status, { enteredRole: roleId });
  }
  refresh();
  return { tone: "info", message: "Gruppe hinzugefügt." };
}

export async function changePlaceGroupAction(
  _previous: PlaceGroupState,
  form: FormData,
): Promise<PlaceGroupState> {
  const [kind, placeId] = place(form);
  const who = await actor();
  const groupId = field(form, "groupId");
  const roleId = field(form, "roleId");
  const version = Number(field(form, "version"));
  const result = await changePlaceGroupRole(kind, who, placeId, groupId, {
    roleId,
    version,
  });
  if (result.status !== "changed") {
    const refused = refusal(result.status, { enteredRole: roleId, version });
    if (result.status !== "version_conflict") return refused;
    const list = await listPlaceGroups(kind, who, placeId);
    const stored =
      list.status === "ok" && list.groups.find(({ id }) => id === groupId);
    if (!stored) return refused;
    return {
      ...refused,
      message: `${refused.message} Gespeichert ist jetzt die Rolle „${stored.roleName}“.`,
      version: stored.version,
    };
  }
  refresh();
  return { tone: "info", message: "Rolle geändert." };
}

export async function removePlaceGroupAction(
  _previous: PlaceGroupState,
  form: FormData,
): Promise<PlaceGroupState> {
  const [kind, placeId] = place(form);
  const result = await removePlaceGroup(
    kind,
    await actor(),
    placeId,
    field(form, "groupId"),
    Number(field(form, "version")),
  );
  if (result.status !== "removed") return refusal(result.status);
  refresh();
  return { tone: "info", message: "Gruppe entfernt." };
}
