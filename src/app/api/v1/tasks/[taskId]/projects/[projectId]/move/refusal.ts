import { ApiError, errors } from "@/lib/api/errors";
import type { MovePreview, MoveToProjectResult } from "@/lib/tasks";
import { nameSubtasks } from "../../../subtree-refusal";
import { refuse } from "../../refusal";

type Refusal = Exclude<
  MovePreview | MoveToProjectResult,
  { status: "ok" | "moved" | "invalid" | "version_conflict" }
>;

export function refuseMove(refusal: Refusal): never {
  switch (refusal.status) {
    case "same_project":
      throw errors.invalidRequest("The task is to leave this project.", "to");
    case "not_in_source":
      throw errors.notFound("The task is not in the project it should leave.");
    case "incomplete": {
      const fields = refusal.missing.map(
        ({ id, name }) => `"${name}" (customFields.${id})`,
      );
      const lacking = [
        fields.length > 0 ? `of this task: ${fields.join(", ")}` : null,
        refusal.subtasks.length > 0
          ? `of tasks below: ${nameSubtasks(refusal.subtasks)}`
          : null,
      ].filter(Boolean);
      throw new ApiError({
        status: 409,
        code: "required_fields_missing",
        message: `Nothing was changed. The target project requires fields that are empty, ${lacking.join("; ")}.`,
        next: "Send values for the fields of this task as customFields. For tasks below, send scope task, or fill their fields first.",
      });
    }
    default:
      return refuse(refusal);
  }
}
