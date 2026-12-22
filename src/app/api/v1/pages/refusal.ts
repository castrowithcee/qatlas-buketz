import { errors } from "@/lib/api/errors";
import { CONTENT_MAX_BYTES, type PageRefusal } from "@/lib/pages";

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
    case "too_large":
      throw errors.tooLarge(
        `The content is larger than ${CONTENT_MAX_BYTES} bytes.`,
        "content",
        "Split the content into several pages.",
      );
  }
}
