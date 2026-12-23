import { errors } from "@/lib/api/errors";
import {
  PAGE_MOVE_MAX_PAGES,
  type PageRefusal,
  type PlaceMoveRefusal,
  type VersionRefusal,
} from "@/lib/pages";

/** The refusals that creating and changing a page have in common. */
export function throwPageRefusal(
  refusal: PageRefusal | { status: "not_found" | "forbidden" | "archived" },
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this place.");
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

export function throwPlaceMoveRefusal(refusal: PlaceMoveRefusal): never {
  switch (refusal.status) {
    case "place_not_found":
      throw errors.notFound("There is no such place.");
    case "place_forbidden":
      throw errors.forbidden("The account may not edit in the target place.");
    case "too_many_pages":
      throw errors.conflict(
        `Nothing was changed. More than ${PAGE_MOVE_MAX_PAGES} pages would move at once.`,
        "pageId",
        "Move the subpages in several steps.",
      );
    default:
      return throwPageRefusal(refusal);
  }
}

export function throwDeletionRefusal(refusal: {
  status: "not_found" | "forbidden" | "too_many_pages";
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
