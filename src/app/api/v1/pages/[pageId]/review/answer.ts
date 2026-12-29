import { throwPageRefusal } from "@/app/api/v1/pages/refusal";
import { errors } from "@/lib/api/errors";
import type { CheckPageReviewResult } from "@/lib/pages";

/** The review, or the refusal thrown, so that the transaction with its Idempotency-Key rolls back. */
export function reviewAnswer(result: CheckPageReviewResult): Response {
  switch (result.status) {
    case "changed":
      return Response.json(result.review);
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "no_review":
      throw errors.conflict(
        "Nobody is to check this page.",
        "pageId",
        "Set when it is to be checked again with PATCH /api/v1/pages/{pageId}/review.",
      );
    default:
      return throwPageRefusal(result);
  }
}
