import { countItems } from "@/app/api/v1/files/items";
import { throwMoveRefusal } from "@/app/api/v1/files/move/request";
import { namedFilePlace } from "@/app/api/v1/files/place";
import { fileCopySchema } from "@/lib/api/endpoints/dateiablage";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  copyFiles,
  discardCopies,
  prepareFilesCopy,
  type CopyFilesRefusal,
} from "@/lib/files";
import { COPY_MAX_BYTES, COPY_MAX_FILES } from "@/lib/pages/rules";

export const dynamic = "force-dynamic";

function throwCopyRefusal(refusal: CopyFilesRefusal): never {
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

export const POST = apiRoute(
  {
    access: "any",
    changes: countItems,
    prepare: async ({ request, auth }) => {
      const body = await parseBody(fileCopySchema, request);
      const { files, folders, folderId } = body;
      const target = { ...namedFilePlace(body)!, folderId };
      const result = await prepareFilesCopy(auth.actor, {
        ...{ files, folders, target },
      });
      return result.status === "prepared" ? result : throwCopyRefusal(result);
    },
    discard: ({ auth }, { copies }) => discardCopies(auth.actor, copies),
  },
  async ({ auth }, prepared) => {
    const result = await copyFiles(auth.actor, prepared);
    if (result.status !== "copied") return throwCopyRefusal(result);
    const { files, folders, skipped } = result;
    return Response.json({ files, folders, skipped }, { status: 201 });
  },
);
