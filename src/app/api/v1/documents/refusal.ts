import { errors } from "@/lib/api/errors";
import { CONTENT_MAX_BYTES, type DocumentRefusal } from "@/lib/documents";

/** The refusals that creating and changing a document have in common. */
export function throwDocumentRefusal(
  refusal: DocumentRefusal | { status: "not_found" | "forbidden" },
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this project.");
    case "invalid":
      throw errors.invalidRequest(refusal.message, refusal.field);
    case "too_large":
      throw errors.tooLarge(
        `The content is larger than ${CONTENT_MAX_BYTES} bytes.`,
        "content",
        "Split the content into several documents.",
      );
  }
}
