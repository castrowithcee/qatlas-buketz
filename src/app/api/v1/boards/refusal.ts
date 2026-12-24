import { errors } from "@/lib/api/errors";
import type { BoardMoveRefusal, InvalidBoard } from "@/lib/boards";
import type { VersionConflict } from "@/lib/db/version";

export function throwBoardRefusal(
  refusal: BoardMoveRefusal | InvalidBoard | VersionConflict,
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this place.");
    case "archived":
      throw errors.conflict(
        "The boards of an archived place can only be read.",
        "place",
        "Bring the place back first.",
      );
    case "place_not_found":
      throw errors.notFound("There is no such place.");
    case "place_forbidden":
      throw errors.forbidden("The account may not edit in the target place.");
    case "invalid":
      throw errors.invalidRequest(refusal.message, refusal.field);
    case "version_conflict":
      throw errors.versionConflict(refusal.currentVersion);
  }
}
