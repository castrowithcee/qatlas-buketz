import { errors } from "@/lib/api/errors";
import type { AdministrationDenied } from "@/lib/permissions";
import { SYNONYM_MAX_TERMS, SYNONYM_TERM_MAX_LENGTH } from "@/lib/search";

/** The refusals that adding, changing and deleting have in common. */
export function throwRefusal(
  status: AdministrationDenied | "invalid_terms",
): never {
  switch (status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not manage the synonyms.");
    case "totp_required":
      throw errors.totpRequired();
    case "invalid_terms":
      throw errors.invalidRequest(
        `Send 2 to ${SYNONYM_MAX_TERMS} different words or sequences of words, each up to ${SYNONYM_TERM_MAX_LENGTH} characters.`,
        "terms",
      );
  }
}
