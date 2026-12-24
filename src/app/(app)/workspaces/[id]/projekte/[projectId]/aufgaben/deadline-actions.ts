"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { changeTask } from "@/lib/tasks";
import { dayOf, deadlineOn } from "@/lib/tasks/calendar-days";
import type { TaskDate } from "@/lib/tasks/rules";
import { isDay, longDay } from "../kalender/address";
import { GONE, SIGNED_OUT, sessionActor, taskOf, text } from "./task-request";

export type DeadlineAnswer = { message: string } &
  /** undo: what takes it back, as `undo` of that request. Not there once it was taken back. */
  ({ status: "moved"; undo?: string } | { status: "refused" });

const undoSchema = z.object({
  version: z.int(),
  deadline: z
    .union([
      z.strictObject({ date: z.string() }),
      z.strictObject({ at: z.string(), timeZone: z.string() }),
    ])
    .nullable(),
});

function readUndo(json: string) {
  try {
    return undoSchema.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}

const NOTHING = "Nichts wurde geändert.";
const CURRENT = `${NOTHING} Du siehst den aktuellen Stand.`;

/**
 * Moves the deadline of a task to `day`, as the account sees the days, or removes it with an empty
 * one. It is based on `version`. With `undo` it takes back a change of the deadline.
 */
export async function moveDeadlineAction(
  _previous: DeadlineAnswer | null,
  form: FormData,
): Promise<DeadlineAnswer> {
  const refused = (message: string): DeadlineAnswer => ({
    status: "refused",
    message,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const own = await taskOf(who, form);
  if (!own) return refused(GONE);
  const { task } = own;
  const isUndo = form.has("undo");
  const undo = isUndo ? readUndo(text(form, "undo")) : undefined;
  const day = text(form, "day");
  if (isUndo ? !undo : day !== "" && !isDay(day)) {
    return refused(`Das ist kein gültiger Tag. ${NOTHING}`);
  }

  const timeZone = await getTimeZone(who);
  const deadline: TaskDate | null = undo
    ? undo.deadline
    : deadlineOn(task.deadline, day || null, timeZone);
  const version = undo?.version ?? Number(text(form, "version"));
  const result = await changeTask(who, task.id, { version, deadline });
  switch (result.status) {
    case "changed":
      refresh();
      return {
        status: "moved",
        message: deadline
          ? `„${task.title}“ ist jetzt am ${longDay(dayOf(deadline, timeZone))} fällig.`
          : `„${task.title}“ hat keine Deadline mehr.`,
        ...(!undo && {
          undo: JSON.stringify({
            version: result.task.version,
            deadline: task.deadline,
          }),
        }),
      };
    case "version_conflict":
      refresh();
      return refused(
        undo
          ? "Die Aufgabe wurde seitdem geändert. Damit nichts davon verloren geht, bleibt ihre Deadline, wie sie ist."
          : `Die Aufgabe wurde inzwischen geändert. ${CURRENT} Versuche es bei Bedarf erneut.`,
      );
    case "forbidden":
      return refused(
        `Dir fehlt die Berechtigung, diese Aufgabe zu ändern. ${NOTHING}`,
      );
    case "not_found":
      return refused(GONE);
    default:
      return refused(`Das ist kein gültiger Tag. ${NOTHING}`);
  }
}
