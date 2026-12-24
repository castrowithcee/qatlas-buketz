import { errors } from "@/lib/api/errors";
import { PAGE_MOVE_MAX_NAMED, type PagesMoveRefusal } from "@/lib/pages";
import { throwPlaceMoveRefusal } from "@/app/api/v1/pages/refusal";

export function throwPagesMoveRefusal(refusal: PagesMoveRefusal): never {
  switch (refusal.status) {
    case "refused":
      throw errors.itemsRefused(
        refusal.pages.map(({ reason, ...page }) => ({ ...page, code: reason })),
      );
    case "wrong_number":
      throw errors.invalidRequest(
        `Send 1 to ${PAGE_MOVE_MAX_NAMED} pages.`,
        "pages",
      );
    case "too_many_pages":
      throw errors.conflict(
        "Nothing was changed. Too many pages would move at once.",
        "pages",
        "Move them in several steps.",
      );
    default:
      return throwPlaceMoveRefusal({ status: refusal.status });
  }
}
