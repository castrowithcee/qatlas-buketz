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

export const executed = (): ApiError =>
  errors.conflict(
    "The import was executed, at least in part, and what was uploaded is no longer there.",
    undefined,
    "Request the execution again to go on with one that failed. For anything else, begin a new import from the same source.",
  );

export const notExecuted = (): ApiError =>
  errors.conflict(
    "The import is not executed.",
    undefined,
    "Read the status of the import. Wait while it is executing, otherwise execute its preview first.",
  );
