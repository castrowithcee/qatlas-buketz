import { errors } from "@/lib/api/errors";
import type { BoardMoveRefusal, InvalidBoard } from "@/lib/boards";
import type { VersionConflict } from "@/lib/db/version";
import { COPY_MAX_BYTES, COPY_MAX_FILES, type CopyRefusal } from "@/lib/pages";

export function throwBoardRefusal(
  refusal: BoardMoveRefusal | CopyRefusal | InvalidBoard | VersionConflict,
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
    case "copy_only":
      throw errors.copyOnly(
        "Copy the board with POST /api/v1/boards/{boardId}/duplicate, or ask whoever manages its place to move it. One in the trash is restored in its own place first.",
      );
    case "invalid":
      throw errors.invalidRequest(refusal.message, refusal.field);
    case "too_much_to_copy":
      throw errors.conflict(
        `Nothing was changed. One call copies at most ${COPY_MAX_FILES} files with ${COPY_MAX_BYTES} bytes together.`,
        "copyLeft",
        "Call without copyLeft.",
      );
    // Only of pages.
    case "pages_locked":
    case "pages_unchangeable":
      throw errors.conflict(
        "Nothing was changed. The board cannot be changed to show copies, because it is too large or its content cannot be read.",
        "copyLeft",
        "Call without copyLeft.",
      );
    case "copy_failed":
      throw errors.unavailable(
        undefined,
        "Nothing was changed. The files could not be copied, because the storage did not take or give their contents.",
      );
    case "version_conflict":
      throw errors.versionConflict(refusal.currentVersion);
  }
}
