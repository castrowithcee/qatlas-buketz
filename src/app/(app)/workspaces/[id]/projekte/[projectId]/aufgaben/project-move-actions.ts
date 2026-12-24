"use server";

import { z } from "zod";
import {
  changeTask,
  getPlacement,
  getTask,
  moveTask,
  moveTaskToProject,
  previewProjectMove,
  SUBTREE_SCOPES,
  type MovePreview,
  type MoveToProjectResult,
  type NewReader,
} from "@/lib/tasks";
import { readProject } from "../project";
import type { Fill } from "./actions";
import { loadTaskForm } from "./data";
import { isTaskId } from "./detail/task-id";
import { SIGNED_OUT, sessionActor, taskOf, text } from "./task-request";
import { readValues, toChange } from "./values";

/** None of the answers refreshes the page: the client leaves the address of a moved task first. */
export type ProjectMoveAnswer = { message: string } & (
  | {
      status: "moved";
      /** What takes it back, as `undo` of that request. Not there once it was taken back. */
      undo?: string;
      /** The task of the address is not in the project of the address any more. */
      left: boolean;
    }
  /**
   * Somebody would see it for the first time, or not any more, or a personal area is involved: nothing
   * happens before `seen` is sent.
   */
  | {
      status: "preview";
      version: number;
      seen: string;
      newReaders: NewReader[];
      losesAccess: boolean;
      releasesAssignee: boolean;
      personalAndTeam: boolean;
      subtasks: number;
    }
  /** The target requires these fields of the task: nothing was moved. */
  | { status: "fill"; version: number; fill: Fill }
  | {
      status: "refused";
      /** The current one, when the request was based on an earlier version. */
      version?: number;
    }
);

type Refused = Exclude<
  MoveToProjectResult | MovePreview,
  { status: "ok" | "moved" | "incomplete" | "invalid" | "version_conflict" }
>;

const NOTHING = "Nichts wurde verschoben.";
const CURRENT = `${NOTHING} Du siehst den aktuellen Stand.`;
const NO_TARGET = `Dorthin lässt sich die Aufgabe nicht mehr verschieben. ${CURRENT}`;

const named = (tasks: { title: string }[]) =>
  tasks.map(({ title }) => `„${title}“`).join(", ");

function refusalText(refusal: Refused, from: string, to: string): string {
  switch (refusal.status) {
    case "not_found":
    case "not_in_source":
      return `Die Aufgabe gibt es hier nicht mehr. ${CURRENT}`;
    case "forbidden":
      return `Dir fehlt die Berechtigung, die Aufgabe aus „${from}“ nach „${to}“ zu verschieben. ${NOTHING}`;
    case "archived":
      return `„${to}“ ist archiviert und nimmt keine Aufgaben auf. ${NOTHING}`;
    case "too_many_subtasks":
      return `Es sind zu viele Unteraufgaben, um sie gemeinsam zu verschieben. ${NOTHING}`;
    case "subtasks_forbidden": {
      const hidden = refusal.hidden > 0 ? ` (${refusal.hidden} verborgen)` : "";
      return `Für Unteraufgaben fehlt dir die Berechtigung: ${named(refusal.tasks)}${hidden}. ${NOTHING}`;
    }
    default:
      return NO_TARGET;
  }
}

const refused = (message: string, version?: number): ProjectMoveAnswer => ({
  status: "refused",
  message,
  version,
});

const undoSchema = z.object({
  to: z.uuid(),
  scope: z.enum(SUBTREE_SCOPES),
  version: z.int(),
  revert: z.object({ tasks: z.array(z.uuid()), stayed: z.array(z.uuid()) }),
  placement: z.object({
    section: z.uuid().nullable(),
    after: z.uuid().nullable(),
  }),
  released: z.array(z.object({ taskId: z.uuid(), assignee: z.uuid() })),
});
type Undo = z.infer<typeof undoSchema>;

function readUndo(json: string): Undo | undefined {
  try {
    return undoSchema.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}

type Who = NonNullable<Awaited<ReturnType<typeof sessionActor>>>;
type Own = NonNullable<Awaited<ReturnType<typeof taskOf>>>;

/** Whether the task stands where it did, as far as its section and the task before it still exist. */
async function placeBack(who: Who, taskId: string, { to, placement }: Undo) {
  const { section } = placement;
  for (const position of [placement, { section }]) {
    const now = await getPlacement(who, to, taskId);
    if (!now) return false;
    const { version } = now;
    const result = await moveTask(who, to, taskId, { version, ...position });
    if (result.status === "moved") return position === placement;
  }
  return false;
}

/** Whether all are assigned again. Whoever was chosen meanwhile stays. */
async function assignBack(who: Who, released: Undo["released"]) {
  let done = true;
  for (const { taskId, assignee } of released) {
    const task = await getTask(who, taskId);
    if (task?.assignee) continue;
    const result =
      task &&
      (await changeTask(who, taskId, { version: task.version!, assignee }));
    done &&= result?.status === "changed";
  }
  return done;
}

/** Takes a move back while nobody has changed the task since. */
async function moveBack(who: Who, own: Own, form: FormData) {
  const undo = readUndo(text(form, "undo"));
  const target = undo && (await readProject(who, undo.to));
  const from = sourceName(own);
  if (!undo || target?.workspaceId !== own.workspaceId) {
    return refused(
      `Das bisherige Projekt gibt es für dich nicht mehr. Die Aufgabe bleibt in „${from}“.`,
    );
  }
  const { to, scope, version, revert } = undo;
  const result = await moveTaskToProject(who, own.taskId, {
    from: own.projectId,
    to,
    scope,
    version,
    revert,
  });
  switch (result.status) {
    case "moved": {
      const exact = await placeBack(who, own.taskId, undo);
      const assigned = await assignBack(who, undo.released);
      const where = exact
        ? ""
        : ", aber nicht genau an der alten Stelle: Dort hat sich inzwischen etwas geändert";
      const unassigned = assigned
        ? ""
        : " Die frühere Zuständigkeit ließ sich nicht wiederherstellen.";
      return moved(
        form,
        result,
        `„${own.task.title}“ liegt wieder in „${target.name}“${where}.${unassigned}`,
      );
    }
    case "version_conflict":
      return refused(
        `Die Aufgabe wurde seitdem geändert. Damit nichts davon verloren geht, bleibt sie in „${from}“. Verschiebe sie bei Bedarf selbst zurück.`,
      );
    case "incomplete":
    case "invalid":
      return refused(NO_TARGET);
    default:
      return refused(refusalText(result, from, target.name));
  }
}

const sourceName = ({ task, projectId }: Own) =>
  task.projects.find(({ id }) => id === projectId.toLowerCase())?.name ?? "";

type Moved = Extract<MoveToProjectResult, { status: "moved" }>;

function moved(
  form: FormData,
  { task, subtree }: Moved,
  message: string,
  undo?: Undo,
): ProjectMoveAnswer {
  const open = text(form, "openTaskId").toLowerCase();
  return {
    status: "moved",
    message,
    left: [task, ...subtree.affected].some(({ id }) => id === open),
    undo: undo && JSON.stringify(undo),
  };
}

/**
 * Moves a task from the project `projectId` to `targetId`. When that changes who sees it, it only
 * shows what would happen until exactly that comes back as `seen`. With `undo` it takes back a move.
 */
export async function moveToProjectAction(
  _previous: ProjectMoveAnswer | null,
  form: FormData,
): Promise<ProjectMoveAnswer> {
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const own = await taskOf(who, form);
  if (!own) {
    return refused(
      form.has("undo")
        ? "Die Aufgabe wurde inzwischen gelöscht oder weiter verschoben. Nichts wurde geändert."
        : `Die Aufgabe gibt es hier nicht mehr. ${CURRENT}`,
    );
  }
  if (form.has("undo")) return moveBack(who, own, form);

  const { workspaceId, projectId, taskId, task } = own;
  const targetId = text(form, "targetId");
  const target = isTaskId(targetId) ? await readProject(who, targetId) : null;
  if (target?.workspaceId !== workspaceId) return refused(NO_TARGET);
  const from = sourceName(own);
  const ends = { from: projectId, to: targetId };
  const preview = await previewProjectMove(who, taskId, ends);
  if (preview.status !== "ok") {
    return refused(refusalText(preview, from, target.name));
  }
  const { newReaders, losesAccess, subtasks } = preview;
  const { releasesAssignee, personalAndTeam } = preview;
  const seen = JSON.stringify([
    targetId,
    newReaders.map(({ id }) => id).sort(),
    losesAccess,
    releasesAssignee,
    personalAndTeam,
    subtasks,
  ]);
  const confirmed = text(form, "seen");
  const matters = newReaders.length > 0 || losesAccess || personalAndTeam;
  if (matters && confirmed !== seen) {
    return {
      status: "preview",
      message: confirmed
        ? "Seit der Vorschau hat sich etwas geändert. Prüfe sie und bestätige erneut."
        : "",
      version: task.version,
      seen,
      newReaders,
      losesAccess,
      releasesAssignee,
      personalAndTeam,
      subtasks,
    };
  }

  // A new task there has all fields of the target, with what can be chosen in them.
  const fields = async () =>
    (await loadTaskForm(who, workspaceId, targetId, null))?.controls.filter(
      ({ field, archived }) => field && !archived,
    ) ?? [];
  const filled = form.getAll("fill");
  const controls =
    filled.length > 0
      ? (await fields()).filter(({ name }) => filled.includes(name))
      : [];
  const read = toChange(controls, readValues(form, controls));
  const result = await moveTaskToProject(who, taskId, {
    ...ends,
    version: Number(text(form, "version")),
    customFields: read.ok ? read.change.customFields : undefined,
  });
  switch (result.status) {
    case "moved": {
      const { undo, placement, released, subtree } = result;
      const along = subtree.affected.length;
      return moved(
        form,
        result,
        [
          `„${task.title}“ liegt jetzt in „${target.name}“ statt in „${from}“.`,
          along > 0 &&
            (along === 1
              ? "1 Unteraufgabe kam mit."
              : `${along} Unteraufgaben kamen mit.`),
          released.length > 0 &&
            "Eine zuständige Person darf dort nicht bearbeiten und wurde ausgetragen.",
        ]
          .filter(Boolean)
          .join(" "),
        { ...undo, scope: undo.scope ?? "subtree", placement, released },
      );
    }
    case "incomplete": {
      if (result.subtasks.length > 0) {
        return refused(
          `„${target.name}“ verlangt Angaben, die diesen Unteraufgaben fehlen: ${named(result.subtasks)}. ${NOTHING} Ordne sie zuerst auch „${target.name}“ zu und fülle die Pflichtfelder dort aus.`,
        );
      }
      const asked = (await fields()).filter(
        ({ name, field }) =>
          filled.includes(name) ||
          result.missing.some(({ id }) => id === field!.id),
      );
      if (asked.length === 0) return refused(NO_TARGET);
      return {
        status: "fill",
        message: filled.length > 0 ? `Noch sind Felder leer. ${NOTHING}` : "",
        version: task.version,
        fill: {
          projectId,
          taskId,
          title: task.title,
          version: task.version,
          status: "",
          controls: asked,
        },
      };
    }
    case "invalid": {
      const label = controls.find(
        ({ field }) => result.field === `customFields.${field!.id}`,
      )?.label;
      return refused(
        `„${label ?? "Eine Angabe"}“ ist nicht gültig oder nicht mehr wählbar. ${NOTHING}`,
      );
    }
    case "version_conflict":
      return refused(
        `Die Aufgabe wurde inzwischen geändert. ${CURRENT} Versuche es bei Bedarf erneut.`,
        result.currentVersion,
      );
    default:
      return refused(refusalText(result, from, target.name));
  }
}
