import { ApiError, errors } from "@/lib/api/errors";
import type { StoreTaskResult } from "@/lib/tasks";
import { refuseIncomplete } from "./incomplete-refusal";

const APPLY_AGAIN =
  "Apply the change to current.description and send it with current.descriptionRevision and a new Idempotency-Key.";

/** The changed task, or the refusal. `forbidden` is the message for who may not change it. */
export function answerChange(
  result: StoreTaskResult,
  forbidden: string,
): Response {
  switch (result.status) {
    case "changed":
      return Response.json(result.task);
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(forbidden);
    case "invalid":
      throw errors.invalidRequest(result.message, result.field);
    case "incomplete":
      return refuseIncomplete(result);
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion, result.current);
    case "unknown_revision":
      throw errors.invalidRequest(
        "The description has no such revision yet.",
        "descriptionRevision",
        "Read the task and send its descriptionRevision.",
      );
    case "revision_expired":
      throw new ApiError({
        status: 409,
        code: "revision_expired",
        message: "A change can no longer be based on this revision.",
        field: "descriptionRevision",
        next: APPLY_AGAIN,
        current: result.current,
      });
    case "block_conflict":
      throw new ApiError({
        status: 409,
        code: "block_conflict",
        message:
          "Nothing was changed. The change would remove or rebuild a part of the description that others changed in the meantime.",
        field: "description",
        next: APPLY_AGAIN,
        current: result.current,
      });
  }
}
