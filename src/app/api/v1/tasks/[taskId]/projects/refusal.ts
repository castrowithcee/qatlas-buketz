import { ApiError, errors } from "@/lib/api/errors";
import type { SharingRefusal } from "@/lib/tasks";
import { nameSubtasks, refuseSubtree } from "../subtree-refusal";

export function refuse(refusal: SharingRefusal): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "project_not_found":
      throw errors.notFound(
        "The project does not exist, or the task is not in it.",
      );
    case "forbidden":
      throw new ApiError({
        status: 403,
        code: "forbidden",
        message: "The account may not share the tasks of this project.",
        field: "projectId",
        next: "Adding needs the permission to edit in this project and in one the task is in, removing only in this one. A project can leave it to its managers: ask one of them.",
      });
    case "other_workspace":
      throw errors.invalidRequest(
        "The project belongs to another workspace than the task.",
        "projectId",
      );
    case "archived":
      throw errors.conflict(
        "The project is archived.",
        "projectId",
        "Choose another project.",
      );
    case "last_project":
      throw errors.conflict(
        "The task is in no other project.",
        "projectId",
        "Add it to another project first, or delete the task.",
      );
    case "subtasks_last_project":
      throw errors.conflict(
        `Nothing was changed. Tasks below this one are in no other project: ${nameSubtasks(refusal.tasks)}.`,
        "projectId",
        "Add them to another project first, or send scope task to remove this task alone.",
      );
    case "subtasks_forbidden":
    case "too_many_subtasks":
      return refuseSubtree(
        refusal,
        "Ask somebody with the permission, or send scope task for this task alone.",
      );
  }
}
