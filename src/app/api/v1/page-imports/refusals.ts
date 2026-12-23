import { errors, type ApiError } from "@/lib/api/errors";

export const notRead = (): ApiError =>
  errors.conflict(
    "The upload was not read yet.",
    undefined,
    "Request the reading with POST and wait until the status is read.",
  );

export const executing = (): ApiError =>
  errors.conflict(
    "The import is being executed.",
    undefined,
    "Wait until the status is executed.",
  );
