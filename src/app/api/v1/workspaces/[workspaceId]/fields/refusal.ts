import type { AdministrationDenied } from "@/lib/permissions";
import { errors } from "@/lib/api/errors";

/** The refusals that the endpoints of custom fields have in common. */
export function throwFieldRefusal(
  status: AdministrationDenied | "invalid_name" | "invalid_after",
): never {
  switch (status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not manage these fields.");
    case "totp_required":
      throw errors.totpRequired();
    case "invalid_name":
      throw errors.invalidRequest(
        "The name is empty or longer than 100 characters.",
        "name",
      );
    case "invalid_after":
      throw errors.invalidRequest(
        "'after' must name another entry of this list.",
        "after",
      );
  }
}
