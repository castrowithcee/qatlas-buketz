import { basePageViewRefusal } from "@/app/api/v1/bases/answer";
import { errors, type ApiError } from "@/lib/api/errors";
import type { ChangeBasePageFormResult } from "@/lib/apps";
import { MAX_PAGE_FORMS } from "@/lib/bases";

/** Why a form for a place on a page stays as it is. */
export function basePageFormRefusal(
  result: Exclude<ChangeBasePageFormResult, { form: unknown }>,
): ApiError {
  switch (result.status) {
    case "too_many":
      return errors.conflict(
        `The page already has ${MAX_PAGE_FORMS} forms.`,
        undefined,
        "Let the block name one of the page that it has already.",
      );
    case "invalid_settings": {
      const parts = result.gaps.map(({ part, id }) => `${part} ${id}`);
      return errors.invalidRequest(
        parts.length > 0
          ? `The table does not offer, or not for this: ${[...new Set(parts)].join(", ")}.`
          : "The settings do not have the form of a form.",
        "settings",
      );
    }
    default:
      return basePageViewRefusal(result);
  }
}
