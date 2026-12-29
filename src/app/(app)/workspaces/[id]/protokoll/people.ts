import type { AuditContent, AuditLine, AuditSubject } from "@/lib/audit";
import type { Permission } from "@/lib/permissions/catalog";
import { LEVEL_NAMES } from "@/app/_ui/apps/level-names";
import { auditKind } from "@/app/_ui/audit-labels";
import { permissionLabels } from "../rollen/text";
import { workspaceAgentLabel } from "@/lib/tasks/actor-label";

/** Words for changes of members, roles, groups and access, whose states are told in src/lib/audit/. */

type State = Record<string, unknown> | null;

/** What an action changes, in the dative. Of access, the kinds are only what it is given in. */
export const CHANGED: Record<string, string> = {
  members: "Mitgliedern",
  roles: "Rollen",
  groups: "Gruppen",
  access: "Zugriffen",
};
export const isAboutPeople = (action: string) => action in CHANGED;

/** Whom a change is about. An address may be left out. */
export function subjectName(subject: AuditSubject | null): string | null {
  if (!subject) return null;
  if (subject.type === "group") return `die Gruppe „${subject.name}“`;
  if (subject.type === "account" && subject.workspaceAgent) {
    return workspaceAgentLabel(subject.name);
  }
  return subject.name ?? "eine Person";
}

/** The rest of the sentence after who did it, for a line with one content that the reader sees. */
export function peopleSentence(
  { action, actor }: AuditLine,
  content: AuditContent,
): string {
  const { kind, before, after, subject, title } = content;
  const who = subjectName(subject);
  const change = !before ? "began" : !after ? "ended" : "changed";
  switch (action) {
    case "members": {
      if (kind === "agent") return agentSentence(change, who, before, after);
      const someone = who ?? "eine Person";
      if (kind === "invitation") {
        return {
          began: `hat ${someone} eingeladen`,
          changed: `hat die Einladung für ${someone} geändert`,
          ended: `hat die Einladung für ${someone} zurückgezogen`,
        }[change];
      }
      const isOwn =
        actor.type === "person" &&
        subject?.type === "account" &&
        subject.id === actor.account?.id;
      if (isOwn && change !== "changed") {
        return change === "began"
          ? "ist dem Workspace beigetreten"
          : "hat den Workspace verlassen";
      }
      return {
        began: `hat ${someone} in den Workspace aufgenommen`,
        changed: `hat die Rolle von ${someone} geändert`,
        ended: `hat ${someone} aus dem Workspace entfernt`,
      }[change];
    }
    case "groups":
      if (who) {
        return {
          began: `hat ${who} in die Gruppe „${title}“ aufgenommen`,
          changed: `hat die Leitung der Gruppe „${title}“ geändert`,
          ended: `hat ${who} aus der Gruppe „${title}“ entfernt`,
        }[change];
      }
      return `hat die Gruppe „${title}“ ${{ began: "angelegt", changed: "umbenannt", ended: "gelöscht" }[change]}`;
    case "roles": {
      const isGone = !after || "replacement" in after;
      return `hat die Rolle „${title}“ ${isGone ? "gelöscht" : before ? "geändert" : "angelegt"}`;
    }
    default: {
      if ((after ?? before) && "offered" in (after ?? before)!) {
        return after
          ? `hat ${who} im Projekt „${title}“ freigegeben`
          : `hat die Freigabe von ${who} im Projekt „${title}“ beendet`;
      }
      const what = `${auditKind(kind).the} „${title}“`;
      if (!who) return `hat den Zugriff auf ${what} geändert`;
      return {
        began: `hat für ${who} den Zugriff auf ${what} erlaubt`,
        changed: `hat für ${who} den Zugriff auf ${what} geändert`,
        ended: `hat für ${who} den Zugriff auf ${what} beendet`,
      }[change];
    }
  }
}

/** An agent of the workspace itself: created, deleted, renamed or handed to somebody else. */
function agentSentence(
  change: "began" | "ended" | "changed",
  who: string | null,
  before: State,
  after: State,
): string {
  const agent = who ?? "einen Agent des Workspace";
  if (change !== "changed") {
    return `hat ${agent} ${change === "began" ? "angelegt" : "gelöscht"}`;
  }
  const done = [
    before && "name" in before && after
      ? `den Agent ‚${String(before.name)}‘ des Workspace in ‚${String(after.name)}‘ umbenannt`
      : "",
    before && "person" in before
      ? `die verantwortliche Person von ${agent} geändert`
      : "",
  ].filter(Boolean);
  return `hat ${done.join(" und ")}`;
}

const nameOf = (value: unknown) =>
  (value as { name?: string } | null)?.name ?? "Gelöschte Rolle";

const personOf = (value: unknown) =>
  `Verantwortlich: ${(value as { name?: string } | null)?.name ?? "Niemand"}`;

/** The permissions that `one` has and `other` has not; all of them when there is no other. */
function ownPermissions(one: State, other: State): string {
  const listOf = (state: State) => (state?.permissions ?? []) as Permission[];
  const own = listOf(one).filter((it) => !listOf(other).includes(it));
  return [
    ...permissionLabels("workspace", own),
    ...permissionLabels("place", own),
  ].join(", ");
}

function stateText(state: State, other: State, none: string): string {
  if (!state) return none;
  if ("offered" in state) return "Freigegeben";
  if ("name" in state && Object.keys(state).length === 1) {
    return String(state.name);
  }
  if ("name" in state && "person" in state) {
    return `${String(state.name)}, ${personOf(state.person)}`;
  }
  if ("person" in state) return personOf(state.person);
  if ("replacement" in state) {
    return `Ersetzt durch „${nameOf(state.replacement)}“`;
  }
  if ("editor" in state) return "Darf bearbeiten";
  if ("lead" in state) return state.lead ? "Leitung" : "Mitglied";
  if ("level" in state) {
    const { level } = state;
    return LEVEL_NAMES[level as keyof typeof LEVEL_NAMES] ?? String(level);
  }
  if ("role" in state) {
    return [
      nameOf(state.role),
      state.responsible ? "verantwortlich" : "",
      state.subpages ? "mit Unterseiten" : "",
    ]
      .filter(Boolean)
      .join(", ");
  }
  const permissions = ownPermissions(state, other);
  return permissions
    ? `${String(state.name)}, mit: ${permissions}`
    : String(state.name);
}

const NONE: Record<string, string> = {
  members: "Kein Mitglied",
  roles: "Keine Rolle",
  groups: "Nicht vorhanden",
  access: "Kein Zugriff",
};

export function peopleChange(
  { kind, before, after, subject }: AuditContent,
  action: string,
): { before: string; after: string } | undefined {
  if (!before && !after) return undefined;
  const none =
    kind === "agent"
      ? "Nicht vorhanden"
      : kind === "invitation"
        ? "Nicht eingeladen"
        : action === "groups" && subject
          ? "Nicht in der Gruppe"
          : NONE[action]!;
  return {
    before: stateText(before, after, none),
    after: stateText(after, before, none),
  };
}
