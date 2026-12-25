import { ApiError, errorBody, errors } from "@/lib/api/errors";
import type {
  DeleteBaseEntryResult,
  DeleteBaseFieldResult,
  DeletedBaseEntry,
  PreviewBaseDeletionResult,
  RestoreBaseEntryResult,
  RestoreBaseFieldResult,
  RestoredBaseEntry,
} from "@/lib/bases";
import { archived } from "./answer";

/** Deleting in a base, previewing that and restoring, for tables, fields and entries. */

type Refusal =
  | Exclude<DeleteBaseEntryResult, { status: "deleted" }>
  | Exclude<DeleteBaseFieldResult, { status: "deleted" }>
  | Exclude<PreviewBaseDeletionResult, { status: "ok" }>
  | Exclude<RestoreBaseEntryResult, { status: "restored" }>
  | Exclude<RestoreBaseFieldResult, { status: "restored" }>;

function refusal(result: Refusal, permission: "edit" | "manage"): ApiError {
  switch (result.status) {
    case "not_found":
    case "no_entry":
      return errors.notFound();
    case "forbidden":
      return errors.forbidden(
        permission === "edit"
          ? "The account may not edit in this base."
          : "The account may not manage this base.",
      );
    case "locked":
    case "restricted":
      return errors.baseProtected(result.status);
    case "archived":
    case "other_archived":
      return archived();
    case "other_forbidden":
      return errors.forbidden(
        "The account may not manage the base of the linked table, whose field goes and comes back along with this one.",
      );
    case "version_conflict":
      return errors.versionConflict(result.currentVersion);
    case "named_twice":
      return errors.invalidRequest("The entry is named twice.", "id");
    case "name_field":
      return new ApiError({
        status: 409,
        code: "name_field",
        message: "The first field names the entries and cannot be deleted.",
        next: "Put another field in front first: PATCH that one with after null.",
      });
  }
}

export function throwBaseTrashRefusal(
  result: Refusal,
  permission: "edit" | "manage",
): never {
  throw refusal(result, permission);
}

export function previewAnswer(
  result: PreviewBaseDeletionResult,
  permission: "edit" | "manage",
): Response {
  if (result.status !== "ok") return throwBaseTrashRefusal(result, permission);
  // What is undefined is left out of the JSON.
  return Response.json({ ...result, status: undefined });
}

/** One answer per entry of a call for several, at its place. */
export const entryResults = (
  results: (DeletedBaseEntry | RestoredBaseEntry)[],
) =>
  results.map((result, index) => {
    if (result.status === "deleted" || result.status === "restored") {
      return { index, ...result, status: 200 };
    }
    const { init } = refusal(result, "edit");
    return { index, status: init.status, ...errorBody(init) };
  });
