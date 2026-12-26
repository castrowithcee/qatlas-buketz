import { throwContentRefusal } from "@/app/api/v1/pages/content-answer";
import { errors } from "@/lib/api/errors";
import type { ContentRefusal } from "@/lib/pages";

/** Like that of a page in a place, without a word about the place. */
export function throwSharedRefusal(refusal: ContentRefusal): never {
  if (refusal.status === "forbidden") {
    throw errors.forbidden(
      "The page is not shared with the account to be edited.",
    );
  }
  if (refusal.status === "restricted") {
    throw errors.pageRestricted(
      "Leave the page as it is, or ask whoever shared it to have the account added to those who may change it.",
    );
  }
  if (refusal.status === "locked") {
    throw errors.pageLocked(
      "Whoever edits the page without a share can unlock it. Ask them if the change is wanted all the same.",
    );
  }
  return throwContentRefusal(refusal);
}
