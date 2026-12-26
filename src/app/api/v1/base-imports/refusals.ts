import { errors, type ApiError } from "@/lib/api/errors";

/** Why the import has no mapping and no preview yet or any more. */
export const refusedStep = (
  status: "not_found" | "not_read" | "closed",
): ApiError => {
  switch (status) {
    case "not_found":
      return errors.notFound();
    case "not_read":
      return errors.conflict(
        "The upload was not read yet.",
        undefined,
        "Request the reading with POST and wait until the status is read.",
      );
    case "closed":
      return errors.conflict(
        "The execution of the import was requested, so it stays as it is.",
        undefined,
        "Begin a new import from the same source.",
      );
  }
};
