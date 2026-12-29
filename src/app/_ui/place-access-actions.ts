"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  addPlaceGroup,
  changePlaceGroupRole,
  listGroupCandidates,
  listPlaceGroups,
  removePlaceGroup,
} from "@/lib/groups";
import { checkPeople } from "@/lib/people";
import type { PlaceKind } from "@/lib/permissions";
import {
  addPlaceMember,
  changePlaceMemberRole,
  findAddCandidate,
  getOwnPlaceRole,
  removePlaceMember,
  type FindCandidateResult,
  type PlaceRole,
} from "@/lib/places";
import { readHolder } from "./holder-choice";

// Who has access to a place, people and groups. The hidden inputs name the place and
// the holder of a role, and the operations treat an id of another kind as unknown.

const MESSAGES = {
  forbidden: "Dafür fehlt dir die Berechtigung.",
  invalid_role: "Diese Rolle gibt es hier nicht. Wähle eine andere.",
  role_not_assignable:
    "Diese Rolle umfasst Rechte, die du hier selbst nicht hast. Wähle eine andere Rolle oder bitte einen Owner darum.",
  invalid_email:
    "Es gibt keine Gruppe mit diesem Namen, die du hinzufügen kannst. Eine Person gibst du mit ihrer E-Mail-Adresse an.",
  unknown_group_choice:
    "Diese Gruppe lässt sich hier nicht mehr hinzufügen. Lade die Seite neu und prüfe den Stand.",
  unknown_choice:
    "Diese Person lässt sich hier nicht mehr hinzufügen. Lade die Seite neu und prüfe den Stand.",
  ambiguous_group:
    "Mehrere Gruppen heißen so. Gib der gemeinten zuerst einen eigenen Namen.",
  not_workspace_member:
    "Dieses Konto ist kein Mitglied des Workspace und lässt sich deshalb nicht hinzufügen.",
  already_member: "Die Person hat hier schon eine eigene Rolle.",
  already_added: "Die Gruppe hat hier schon eine Rolle.",
  unknown_member: "Die Person hat hier keine eigene Rolle mehr.",
  unknown_group: "Die Gruppe hat hier keine Rolle mehr.",
  version_conflict:
    "Die Rolle wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
} as const;
const LAST_MANAGER = {
  user: "Die letzte Person, die hier verwalten darf, behält ihre Rolle. Gib zuerst einer anderen Person oder Gruppe die Rolle Verwalter.",
  group:
    "Nur über diese Gruppe darf hier jemand verwalten. Gib zuerst einer anderen Person oder Gruppe die Rolle Verwalter.",
};

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

type Place = { kind: PlaceKind; id: string };
const placeOf = (form: FormData): Place =>
  form.has("projectId")
    ? { kind: "project", id: field(form, "projectId") }
    : form.has("baseId")
      ? { kind: "base", id: field(form, "baseId") }
      : form.has("personalId")
        ? { kind: "personal", id: field(form, "personalId") }
        : { kind: "teamspace", id: field(form, "teamspaceId") };

type Holder = { kind: "user" | "group"; id: string };
const holderOf = (form: FormData): Holder =>
  form.has("groupId")
    ? { kind: "group", id: field(form, "groupId") }
    : { kind: "user", id: field(form, "userId") };

const messageOf = (
  status: keyof typeof MESSAGES | "last_manager",
  { kind }: Holder,
) => (status === "last_manager" ? LAST_MANAGER[kind] : MESSAGES[status]);

/** The acting account of the session; without one the visitor is sent to the sign-in. */
async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

export type AddAccessState = {
  notice?: { tone: "info" | "error"; message: string };
  /** What was entered and not found. */
  entered?: string;
  /** Who would get access, to be confirmed. */
  candidate?: {
    kind: Holder["kind"];
    id: string;
    message: string;
    roles: PlaceRole[];
    roleId: string;
  };
} | null;

const people = (count: number) =>
  count === 1 ? "1 Person erhält" : `${count} Personen erhalten`;

/**
 * Finds the group or person that was chosen, or a group by its name and a person by the address, and says who gets
 * access.
 */
async function findCandidate(
  who: Actor,
  { kind, id }: Place,
  entered: string,
): Promise<AddAccessState> {
  const refused = (message: string): AddAccessState => ({
    notice: { tone: "error", message },
    entered,
  });
  const chosen = readHolder(entered);
  if (chosen.kind === "user") return personCandidate(who, { kind, id }, chosen);
  // A personal area takes people only.
  const candidates =
    kind === "personal" ? [] : await listGroupCandidates(kind, who, id);
  const [group, another] = (candidates ?? []).filter((candidate) =>
    chosen.kind === "group"
      ? candidate.id === chosen.id
      : candidate.name.toLowerCase() === chosen.text.toLowerCase(),
  );
  // Names are not unique, and the wrong group must not get access.
  if (another) return refused(MESSAGES.ambiguous_group);
  if (group && kind !== "personal") {
    const list = await listPlaceGroups(kind, who, id, {
      limit: 1,
      after: null,
    });
    if (list.status !== "ok") return refused(MESSAGES.forbidden);
    const { memberCount, externalCount } = group;
    return {
      candidate: {
        kind: "group",
        id: group.id,
        message:
          memberCount === 0
            ? `Die Gruppe „${group.name}“ hat noch keine Mitglieder. Wer später dazukommt, erhält Zugriff.`
            : `${people(memberCount)} über die Gruppe „${group.name}“ Zugriff, davon ${externalCount === 0 ? "keine extern" : `${externalCount} extern`}.`,
        roles: list.roles,
        // The one with the fewest permissions.
        roleId: list.roles[0]?.id ?? "",
      },
    };
  }
  if (chosen.kind === "group") return refused(MESSAGES.unknown_group_choice);
  const found = await findAddCandidate(kind, who, id, entered);
  if (found.status !== "ok") {
    return refused(
      kind === "personal" && found.status === "invalid_email"
        ? "Gib die E-Mail-Adresse einer Person aus dem Workspace an."
        : MESSAGES[found.status],
    );
  }
  return confirming(
    found,
    `${found.candidate.name} <${found.candidate.email}>`,
  );
}

/** Somebody whom a search found, with what tells them apart from others of the same name. */
async function personCandidate(
  who: Actor,
  { kind, id }: Place,
  chosen: { id: string },
): Promise<AddAccessState> {
  const scope = { kind: "place_access" as const, placeId: id };
  const [person] = await checkPeople(who, scope, [chosen.id]);
  const found =
    person && (await findAddCandidate(kind, who, id, { accountId: person.id }));
  if (found?.status !== "ok") {
    return {
      notice: {
        tone: "error",
        message: MESSAGES[found?.status ?? "unknown_choice"],
      },
    };
  }
  const groups = person!.groups.map(({ name }) => name).join(", ");
  return confirming(
    found,
    [
      person!.name,
      ...(person!.email ? [`<${person!.email}>`] : []),
      ...(groups ? [`(${groups})`] : []),
    ].join(" "),
  );
}

const confirming = (
  { candidate, roles }: Extract<FindCandidateResult, { status: "ok" }>,
  name: string,
): AddAccessState => ({
  candidate: {
    kind: "user",
    id: candidate.userId,
    message:
      `${name} erhält Zugriff.` +
      (candidate.external
        ? " Achtung: Das Konto ist ein Gast und damit extern."
        : ""),
    roles,
    roleId: candidate.defaultRoleId,
  },
});

/** Two steps: with `who` it shows who would get access and writes nothing, with a role it gives it. */
export async function addAccessAction(
  previous: AddAccessState,
  form: FormData,
): Promise<AddAccessState> {
  const who = await actor();
  const place = placeOf(form);
  if (form.has("who")) return findCandidate(who, place, field(form, "who"));
  const holder = holderOf(form);
  const roleId = field(form, "roleId");
  const result =
    holder.kind === "group" && place.kind !== "personal"
      ? await addPlaceGroup(place.kind, who, place.id, {
          groupId: holder.id,
          roleId,
        })
      : await addPlaceMember(place.kind, who, place.id, {
          userId: holder.id,
          roleId,
        });
  if (result.status !== "added") {
    return {
      notice: { tone: "error", message: messageOf(result.status, holder) },
      candidate: previous?.candidate && { ...previous.candidate, roleId },
    };
  }
  refresh();
  return {
    notice: {
      tone: "info",
      message:
        holder.kind === "group"
          ? "Gruppe hinzugefügt."
          : form.has("agent")
            ? "Agent hinzugefügt."
            : "Person hinzugefügt.",
    },
  };
}

/** The own role of a person or group here. Its version is null for a person, who has none. */
async function ownRole(who: Actor, place: Place, { kind, id }: Holder) {
  if (kind === "group") {
    if (place.kind === "personal") return null;
    const list = await listPlaceGroups(place.kind, who, place.id);
    const group =
      list.status === "ok" && list.groups.find((entry) => entry.id === id);
    return group ? { roleId: group.roleId, version: group.version } : null;
  }
  const roleId = await getOwnPlaceRole(place.kind, who, place.id, id);
  return roleId === null ? null : { roleId, version: null };
}

export type RoleAnswer =
  /** `version` is when it was read: a role of a person has no version of its own. */
  | { status: "saved"; value: string; version: number }
  | { status: "refused"; message: string; entered: string; current?: string };

/** Saves a role, unless somebody else changed it since it was shown as `base`. */
export async function saveRoleAction(
  _previous: RoleAnswer | null,
  form: FormData,
): Promise<RoleAnswer> {
  const who = await actor();
  const place = placeOf(form);
  const holder = holderOf(form);
  const roleId = field(form, "roleId");
  const refused = (message: string, current?: string): RoleAnswer => ({
    status: "refused",
    message,
    entered: roleId,
    current,
  });
  const now = await ownRole(who, place, holder);
  const unknown = holder.kind === "group" ? "unknown_group" : "unknown_member";
  // Not refreshed: the row would take its message with it.
  if (!now) return refused(MESSAGES[unknown]);
  if (now.roleId !== roleId) {
    if (now.roleId !== field(form, "base")) {
      refresh();
      return refused(MESSAGES.version_conflict, now.roleId);
    }
    const result =
      now.version === null || place.kind === "personal"
        ? await changePlaceMemberRole(
            place.kind,
            who,
            place.id,
            holder.id,
            roleId,
          )
        : await changePlaceGroupRole(place.kind, who, place.id, holder.id, {
            roleId,
            version: now.version,
          });
    if (result.status !== "changed" && result.status !== "removed") {
      return refused(messageOf(result.status, holder));
    }
    refresh();
  }
  return { status: "saved", value: roleId, version: Date.now() };
}

export type RemoveAccessState = {
  tone: "info" | "error";
  message: string;
} | null;

export async function removeAccessAction(
  _previous: RemoveAccessState,
  form: FormData,
): Promise<RemoveAccessState> {
  const who = await actor();
  const place = placeOf(form);
  const holder = holderOf(form);
  const result =
    holder.kind === "group" && place.kind !== "personal"
      ? await removePlaceGroup(
          place.kind,
          who,
          place.id,
          holder.id,
          Number(field(form, "version")),
        )
      : await removePlaceMember(place.kind, who, place.id, holder.id);
  if (result.status !== "removed" && result.status !== "changed") {
    if (result.status === "version_conflict") refresh();
    return { tone: "error", message: messageOf(result.status, holder) };
  }
  refresh();
  return { tone: "info", message: "Zugriff entzogen." };
}
