import { ApiError, errors } from "@/lib/api/errors";
import { invalidCursor } from "@/lib/api/query";
import { archived } from "./answer";

/** Why the history of a base is not shown or not taken back. */
export function throwBaseHistoryRefusal({
  status,
}: {
  status:
    | "not_found"
    | "forbidden"
    | "archived"
    | "locked"
    | "restricted"
    | "no_line"
    | "invalid_cursor"
    | "invalid_state"
    | "conversion";
}): never {
  switch (status) {
    case "not_found":
    case "no_line":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not see the history of this base, or not edit in it.",
      );
    case "locked":
    case "restricted":
      throw errors.baseProtected(status);
    case "archived":
      throw archived();
    case "invalid_cursor":
      throw invalidCursor();
    case "invalid_state":
      throw errors.invalidRequest(
        "Not the state of a preview.",
        "state",
        "Request the preview and send its state as it is.",
      );
    case "conversion":
      throw new ApiError({
        status: 409,
        code: "not_undoable",
        message: "The conversion of a field cannot be taken back.",
        next: "Convert the field again, or change its values.",
      });
  }
}
