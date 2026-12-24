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
  return throwContentRefusal(refusal);
}
