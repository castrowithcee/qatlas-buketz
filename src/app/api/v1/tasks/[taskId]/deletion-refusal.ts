import { ApiError, errors } from "@/lib/api/errors";
import type { DeleteTaskResult } from "@/lib/tasks";
import { refuseSubtree } from "./subtree-refusal";

export function refuseDeletion(
  refusal: Exclude<
    DeleteTaskResult,
    { status: "deleted" | "version_conflict" }
  >,
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not delete this task.");
    case "other_projects":
      throw new ApiError({
        status: 403,
        code: "forbidden",
        message:
          "The task also belongs to a project in which the account may not edit.",
        next: "Remove the assignment of the task to your project instead of deleting it.",
      });
    case "subtasks_forbidden":
    case "too_many_subtasks":
      return refuseSubtree(
        refusal,
        "Move the tasks directly below this one out of it first, or ask somebody who may edit in all of their projects.",
      );
  }
}
