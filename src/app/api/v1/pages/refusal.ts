import { errors } from "@/lib/api/errors";
import {
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  COPY_MAX_PAGES,
  PAGE_MOVE_MAX_PAGES,
  type CopyRefusal,
  type PageRefusal,
  type PlaceMoveRefusal,
  type VersionRefusal,
} from "@/lib/pages";

/** The refusals that creating and changing a page have in common. */
export function throwPageRefusal(
  refusal:
    | PageRefusal
    | {
        status:
          "not_found" | "forbidden" | "archived" | "restricted" | "locked";
      },
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this place.");
    case "restricted":
      throw errors.pageRestricted();
    case "locked":
      throw errors.pageLocked();
    case "archived":
      throw errors.conflict(
        "An archived place takes no page.",
        "place",
        "Bring the place back first.",
      );
    case "invalid":
      throw errors.invalidRequest(refusal.message, refusal.field);
  }
}

export function throwPlaceMoveRefusal({
  status,
}: {
  status: (PlaceMoveRefusal | CopyRefusal)["status"];
}): never {
  switch (status) {
    case "place_not_found":
      throw errors.notFound("There is no such place.");
    case "copy_only":
      throw errors.copyOnly(
        "Copy the page with POST /api/v1/pages/copy, or ask whoever manages its place to move it. One in the trash is restored in its own place first.",
      );
    case "managers_only":
      throw errors.pageRestrictedToPlace();
    case "place_forbidden":
      throw errors.forbidden("The account may not edit in the target place.");
    case "too_many_pages":
      throw errors.conflict(
        `Nothing was changed. More than ${PAGE_MOVE_MAX_PAGES} pages would move at once.`,
        "pageId",
        "Move the subpages in several steps.",
      );
    case "too_much_to_copy":
      throw errors.conflict(
        `Nothing was changed. One call copies at most ${COPY_MAX_FILES} files with ${COPY_MAX_BYTES} bytes together, shown on ${COPY_MAX_PAGES} pages.`,
        "copyLeft",
        "Call without copyLeft, or move the subpages in several steps.",
      );
    case "pages_unchangeable":
      throw errors.conflict(
        "Nothing was changed. One of the pages cannot be changed to show copies, because it is too large or was written by a newer version of the app.",
        "copyLeft",
        "Call without copyLeft.",
      );
    case "pages_locked":
      throw errors.pageLocked(
        "Call without copyLeft, or unlock every page that shows one of the files with PUT /api/v1/pages/{pageId}/protection.",
      );
    case "copy_failed":
      throw errors.unavailable(
        undefined,
        "Nothing was changed. The files could not be copied, because the storage did not take or give their contents.",
      );
    default:
      return throwPageRefusal({ status });
  }
}

export function throwDeletionRefusal(refusal: {
  status: "not_found" | "forbidden" | "restricted" | "too_many_pages";
}): never {
  if (refusal.status === "too_many_pages") {
    throw errors.conflict(
      `Nothing was changed. More than ${PAGE_MOVE_MAX_PAGES} pages would be deleted at once.`,
      "pageId",
      "Delete the subpages in several steps.",
    );
  }
  return throwPageRefusal({ status: refusal.status });
}

export function throwVersionRefusal(refusal: VersionRefusal): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not see or save the versions of this page.",
      );
    case "invalid":
      throw errors.invalidRequest(refusal.message, refusal.field);
  }
}
