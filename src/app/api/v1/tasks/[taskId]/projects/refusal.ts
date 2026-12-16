import { ApiError, errors } from "@/lib/api/errors";
import type { SharingRefusal } from "@/lib/tasks";

export function refuse({ status }: SharingRefusal): never {
  switch (status) {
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
  }
}
