import { throwMoveRefusal } from "@/app/api/v1/files/move/request";
import { errors } from "@/lib/api/errors";
import type { CopyFilesRefusal } from "@/lib/files";
import { COPY_MAX_BYTES, COPY_MAX_FILES } from "@/lib/pages/rules";

export function throwCopyRefusal(refusal: CopyFilesRefusal): never {
  switch (refusal.status) {
    case "too_much_to_copy":
      throw errors.conflict(
        `Nothing was created. One call copies at most ${COPY_MAX_FILES} files and as many folders, with ${COPY_MAX_BYTES} bytes together.`,
        "files",
        "Copy them in several steps.",
      );
    case "not_released":
      throw errors.conflict(
        "Nothing was created. The virus scan has released none of the files.",
        "files",
        "Try again when their scan is done.",
      );
    case "elsewhere":
      throw errors.unavailable();
    case "copy_failed":
      throw errors.unavailable(
        undefined,
        "Nothing was created. The files could not be copied, because the storage did not take or give their contents.",
      );
    default:
      return throwMoveRefusal({ status: refusal.status });
  }
}
