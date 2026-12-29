import { z } from "zod";
import { SCHEDULE_MAX_TASKS, SCHEDULE_RULES } from "@/lib/tasks/schedule";
import { versionField, type Endpoint } from "../contract";
import { taskId } from "../task-ids";
import { deadlineField, plannedField, taskParamsSchema } from "./aufgaben";

/** Moving a task in time together with the tasks that wait for it. */

const datesShape = { planned: plannedField, deadline: deadlineField };
const changeShape = {
  planned: plannedField.optional(),
  deadline: deadlineField.optional(),
  rule: z.enum(SCHEDULE_RULES).optional().meta({
    description:
      "What happens to the tasks that wait for this one, directly or through others. none, the default: nothing. overlap: when the deadline moves back, a task that would then begin on or before the last day of what it waits for begins the day after the last of these, keeps its length, and so on. gap: when the deadline moves, all of them move by the same distance, also forward, each one once.",
  }),
  skipWeekends: z.boolean().optional().meta({
    description:
      "Default false. true: Saturday and Sunday do not count for lengths and distances, and a day that changes, also one named here, moves on from a weekend to Monday.",
  }),
};
const revertSchema = z.strictObject({
  tasks: z
    .array(z.strictObject({ id: taskId(), version: z.int(), ...datesShape }))
    .min(1)
    .max(SCHEDULE_MAX_TASKS + 1),
  proof: z.string().max(100).meta({
    description:
      "Shows that the operation of this account replaced these dates.",
  }),
});
const NEEDS_DATE = "Send planned or deadline.";
const hasDate = (change: { planned?: unknown; deadline?: unknown }) =>
  change.planned !== undefined || change.deadline !== undefined;

export const schedulePreviewSchema = z
  .strictObject(changeShape)
  .refine(hasDate, NEEDS_DATE);
export const scheduleSchema = z
  .strictObject({
    version: versionField,
    ...changeShape,
    revert: revertSchema.optional().meta({
      description:
        "To take an operation back: send undo of its answer as the body, without anything else.",
    }),
  })
  .refine((body) => body.revert !== undefined || hasDate(body), NEEDS_DATE)
  .refine(
    (body) =>
      body.revert === undefined ||
      Object.entries(body).every(
        ([key, value]) =>
          key === "version" || key === "revert" || value === undefined,
      ),
    {
      path: ["revert"],
      message: "It restores the former dates and takes no other change.",
    },
  );

const outcomeShape = {
  tasks: z
    .array(
      z.object({
        id: z.uuid(),
        version: z.int(),
        ...datesShape,
        former: z
          .object(datesShape)
          .meta({ description: "The dates it had before." }),
      }),
    )
    .meta({
      description:
        "Every task with other dates, {taskId} first. Empty when nothing changes.",
    }),
  movedAlong: z
    .int()
    .meta({ description: "How many of them are not {taskId}." }),
  conflicts: z
    .array(
      z.object({
        taskId: z.uuid(),
        blockerId: z.uuid().meta({ description: "What the task waits for." }),
        reason: z.enum(["overlap", "not_editable"]).meta({
          description:
            "overlap: the task begins on or before the last day of the blocker. not_editable: the rule would have moved the task, but the account may not edit it.",
        }),
      }),
    )
    .meta({
      description:
        "What remains between the changed tasks and those they wait for or that wait for them, as far as the account sees them.",
    }),
  hiddenNotMoved: z.int().meta({
    description:
      "Number of dependencies on the moved tasks whose waiting task the account does not see, counted like hiddenDependencies. None of these tasks moved, whether it had to or not. 0 with the rule none.",
  }),
};
export const scheduleOutcomeSchema = z.object(outcomeShape);
export const scheduleResultSchema = z.object({
  ...outcomeShape,
  undo: z.object({ version: z.int(), revert: revertSchema }).nullable().meta({
    description:
      "The body of the same request that restores the former dates of all these tasks, for this account and as long as none of them has changed. null when nothing changed.",
  }),
});

const SCHEDULE = "/api/v1/tasks/{taskId}/schedule";
const COUNTING =
  "A task lasts from planned to deadline, in whole days of the time zone of the account. Without planned, and for a milestone, it begins on the day of its deadline. A date with a time keeps its time and time zone. A task without a deadline or with a status that is not open never moves along, nor does what waits for it.";

export const zeitplanEndpoints: readonly Endpoint[] = [
  {
    method: "POST",
    path: SCHEDULE,
    summary: "Move a task in time with the tasks that wait for it",
    description: `Gives the task other dates and moves along what rule says, all or nothing. Without rule it changes this task alone. ${COUNTING} Needs the permission to edit the task. One that waits for it and that the account may not edit stays and is named under conflicts. 400 when the task would begin after its deadline. 409 when more than ${SCHEDULE_MAX_TASKS} tasks depend on it, and for revert when one of the tasks has changed since.`,
    params: taskParamsSchema,
    body: scheduleSchema,
    responses: { 200: scheduleResultSchema },
    versioned: true,
    batch: async () =>
      (await import("@/app/api/v1/tasks/[taskId]/schedule/route")).POST,
  },
  {
    method: "POST",
    path: `${SCHEDULE}/preview`,
    summary: "What moving a task in time would do",
    description: `Answers what the request without preview would answer for the current state, and is refused like it. Changes nothing. ${COUNTING}`,
    params: taskParamsSchema,
    body: schedulePreviewSchema,
    storesNothing: true,
    responses: { 200: scheduleOutcomeSchema },
    errors: [409],
  },
];
