import { ApiError, errors } from "@/lib/api/errors";
import type { TaskRestorationPreview } from "@/lib/tasks";
import { refuseSubtree } from "../subtree-refusal";

export function refuseRestoration(
  refusal: Exclude<TaskRestorationPreview, { status: "ok" }>,
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound("The task is not in the trash.");
    case "project_not_found":
      throw errors.notFound("There is no such project.");
    case "project_forbidden":
      throw errors.forbidden(
        "The account may not put tasks of other projects into this one.",
      );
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
    case "former_projects_forbidden": {
      const named = refusal.projects.map(({ id, name }) => `"${name}" (${id})`);
      if (refusal.hidden > 0) {
        named.push(`${refusal.hidden} that the account does not see`);
      }
      throw new ApiError({
        status: 403,
        code: "forbidden",
        message: `Nothing was changed. The account may not take tasks out of projects in which they were: ${named.join(", ")}.`,
        next: "Restore the task without projectId, or ask somebody who may edit in all of these projects.",
      });
    }
    case "subtasks_forbidden":
    case "too_many_subtasks":
      return refuseSubtree(
        refusal,
        "Ask somebody who may edit in a project of each of them, or restore single tasks below this one.",
      );
  }
}
