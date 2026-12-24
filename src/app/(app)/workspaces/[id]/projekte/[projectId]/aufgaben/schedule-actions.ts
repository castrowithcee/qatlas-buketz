"use server";

import { refresh } from "next/cache";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { scheduleSchema } from "@/lib/api/endpoints/zeitplan";
import {
  addDependency,
  removeDependency,
  rescheduleTask,
  type RescheduleResult,
} from "@/lib/tasks";
import type { TaskDate } from "@/lib/tasks/rules";
import { SCHEDULE_MAX_TASKS, type ScheduleDates } from "@/lib/tasks/schedule";
import { isTaskId } from "./detail/task-id";
import { GONE, SIGNED_OUT, sessionActor, taskOf, text } from "./task-request";
import { shortDate } from "./values";

type Current = ScheduleDates & { version: number };
export type ScheduleAnswer = { message: string } & (
  | {
      status: "moved";
      version: number;
      /** What takes it back, as `change` of that request. Null when there is nothing to take back. */
      undo: string | null;
    }
  /** current: somebody else was faster, and this is what holds now. */
  | { status: "refused"; current?: Current }
);

const NOTHING = "Nichts wurde geändert.";
const FORBIDDEN = `Dir fehlt die Berechtigung, diese Aufgabe zu ändern. ${NOTHING}`;
const INCOMPLETE = `Die Anfrage ist unvollständig. ${NOTHING} Lade die Seite neu.`;
const KEPT =
  "Eine der Aufgaben wurde seitdem geändert. Damit nichts davon verloren geht, bleiben alle Termine, wie sie sind.";

const count = (number: number, one: string, many: string) =>
  number === 1 ? `1 ${one}` : `${number} ${many}`;

function readChange(json: string) {
  try {
    return scheduleSchema.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}

/** When the task lies, in few words. */
function spanOf({ planned, deadline }: ScheduleDates, timeZone: string) {
  const day = (value: TaskDate) => shortDate(value, new Date(), timeZone);
  if (!deadline) return planned ? `ab ${day(planned)}` : "ohne Termin";
  return planned && day(planned) !== day(deadline)
    ? `${day(planned)} bis ${day(deadline)}`
    : day(deadline);
}

/** What came of the tasks that wait. Those the account does not see are only counted. */
function followersOf(
  schedule: Extract<RescheduleResult, { status: "ok" }>["schedule"],
  isUndo: boolean,
): string[] {
  const { movedAlong, conflicts, hiddenNotMoved } = schedule;
  const fixed = new Set(
    conflicts
      .filter(({ reason }) => reason === "not_editable")
      .map(({ taskId }) => taskId),
  ).size;
  const overlaps = conflicts.filter(
    ({ reason }) => reason === "overlap",
  ).length;
  return [
    movedAlong > 0 &&
      `${count(movedAlong, "abhängige Aufgabe", "abhängige Aufgaben")} ${isUndo ? "ebenso zurückgesetzt" : "mitgezogen"}.`,
    fixed > 0 &&
      `${count(fixed, "abhängige Aufgabe bleibt", "abhängige Aufgaben bleiben")} stehen, weil du sie nicht bearbeiten darfst.`,
    hiddenNotMoved > 0 &&
      `${count(hiddenNotMoved, "abhängige Aufgabe ohne Zugriff bleibt", "abhängige Aufgaben ohne Zugriff bleiben")} stehen.`,
    overlaps > 0 &&
      `${count(overlaps, "Konflikt bleibt", "Konflikte bleiben")}.`,
  ].filter((part) => part !== false);
}

/**
 * Gives a task other dates in the days of the account and moves along what the rule of the view says.
 * `change` is the body of the same request to the API, so is what takes it back.
 */
export async function rescheduleAction(
  _previous: ScheduleAnswer | null,
  form: FormData,
): Promise<ScheduleAnswer> {
  const refused = (message: string, current?: Current): ScheduleAnswer => ({
    status: "refused",
    message,
    ...(current && { current }),
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const own = await taskOf(who, form);
  if (!own) return refused(GONE);
  const change = readChange(text(form, "change"));
  if (change?.version === undefined) return refused(INCOMPLETE);
  const { version, ...input } = change;
  const { task } = own;
  const isUndo = input.revert !== undefined;
  const result = await rescheduleTask(who, task.id, { ...input, version });
  switch (result.status) {
    case "ok": {
      refresh();
      const { schedule } = result;
      const named = schedule.tasks.find(({ id }) => id === task.id);
      const span = spanOf(
        {
          planned: task.milestone ? null : (named ?? task).planned,
          deadline: (named ?? task).deadline,
        },
        await getTimeZone(who),
      );
      return {
        status: "moved",
        version: named?.version ?? version,
        message: [
          `„${task.title}“: ${isUndo ? "wieder " : ""}${span}.`,
          ...followersOf(schedule, isUndo),
        ].join(" "),
        undo: isUndo || !schedule.undo ? null : JSON.stringify(schedule.undo),
      };
    }
    case "version_conflict": {
      refresh();
      return isUndo
        ? refused(KEPT)
        : refused(
            `„${task.title}“ wurde inzwischen geändert. ${NOTHING} Du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.`,
            {
              version: task.version,
              planned: task.planned,
              deadline: task.deadline,
            },
          );
    }
    case "outdated_revert":
      refresh();
      return refused(KEPT);
    case "revert_forbidden":
      return refused(
        `Eine der mitgezogenen Aufgaben darfst du nicht mehr bearbeiten. ${NOTHING}`,
      );
    case "forbidden":
      return refused(FORBIDDEN);
    case "not_found":
      return refused(GONE);
    case "too_many_tasks":
      return refused(
        `Mehr als ${SCHEDULE_MAX_TASKS} Aufgaben hängen von „${task.title}“ ab. ${NOTHING} Stelle unter „Anzeige“ ein, dass abhängige Aufgaben nicht verschoben werden.`,
      );
    case "unknown_revert":
      return refused(INCOMPLETE);
    case "invalid":
      return refused(
        result.field === "planned"
          ? `Der Beginn von „${task.title}“ läge nach der Deadline. ${NOTHING}`
          : `Der Termin liegt außerhalb des Kalenders. ${NOTHING}`,
      );
  }
}

export type LinkAnswer = {
  status: "changed" | "refused";
  message: string;
};

/**
 * Lets the task of the address wait for another one, `blockerId`, or with the intent remove no longer.
 * What is already so is refused, so that nobody takes back what somebody else did.
 */
export async function linkTasksAction(
  _previous: LinkAnswer | null,
  form: FormData,
): Promise<LinkAnswer> {
  const refused = (message: string): LinkAnswer => ({
    status: "refused",
    message,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const own = await taskOf(who, form);
  if (!own) return refused(GONE);
  const { task } = own;
  const blockerId = text(form, "blockerId");
  const intent = text(form, "intent");
  if (!isTaskId(blockerId) || (intent !== "add" && intent !== "remove")) {
    return refused(INCOMPLETE);
  }
  const isAdded = intent === "add";
  if (isAdded && task.blockedBy.some(({ id }) => id === blockerId)) {
    refresh();
    return refused(`„${task.title}“ wartet schon auf diese Aufgabe.`);
  }
  const result = await (isAdded ? addDependency : removeDependency)(
    who,
    task.id,
    blockerId,
  );
  switch (result.status) {
    case "ok": {
      refresh();
      const all = isAdded ? result.dependencies.blockedBy : task.blockedBy;
      const title = all.find(({ id }) => id === blockerId)?.title ?? "";
      return {
        status: "changed",
        message: `„${task.title}“ wartet ${isAdded ? "jetzt" : "nicht mehr"} auf „${title}“.`,
      };
    }
    case "cycle":
      return refused(
        "Das ergäbe einen Kreis, in dem Aufgaben aufeinander warten. Nichts wurde verbunden.",
      );
    case "forbidden":
      return refused(
        `Dir fehlt die Berechtigung, „${task.title}“ zu ändern. ${NOTHING}`,
      );
    case "other_workspace":
      return refused(
        `Die Aufgaben gehören zu verschiedenen Workspaces. ${NOTHING}`,
      );
    case "not_found":
    case "blocker_not_found":
      refresh();
      return refused(
        isAdded
          ? `Die andere Aufgabe gibt es nicht mehr oder du siehst sie nicht. ${NOTHING}`
          : "Diese Abhängigkeit gibt es nicht mehr.",
      );
  }
}
