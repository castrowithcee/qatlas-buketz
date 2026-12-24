import { errors } from "@/lib/api/errors";
import type { RescheduleResult } from "@/lib/tasks";
import { SCHEDULE_MAX_TASKS } from "@/lib/tasks/schedule";

export function refuseSchedule(
  refusal: Exclude<RescheduleResult, { status: "ok" }>,
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit this task.");
    case "invalid":
      throw errors.invalidRequest(refusal.message, refusal.field);
    case "version_conflict":
      throw errors.versionConflict(refusal.currentVersion);
    case "too_many_tasks":
      throw errors.conflict(
        `Nothing was changed. More than ${SCHEDULE_MAX_TASKS} tasks depend on this one, too many for one request.`,
        "rule",
        "Send rule none to move this task alone.",
      );
    case "unknown_revert":
      throw errors.invalidRequest(
        "This is not what an operation of this account on this task answered.",
        "revert",
        "Send undo of the answer unchanged, on the same task.",
      );
    case "outdated_revert":
      throw errors.conflict(
        "Nothing was changed. One of the tasks has changed since, or the account does not see it any more.",
        "revert",
        "Read the tasks and change their dates one by one.",
      );
    case "revert_forbidden":
      throw errors.forbidden(
        "Nothing was changed. The account may not edit all of these tasks any more.",
      );
  }
}
