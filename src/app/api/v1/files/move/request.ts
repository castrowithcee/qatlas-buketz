import type { z } from "zod";
import { tooDeep } from "@/app/api/v1/file-folders/answer";
import { namedFilePlace } from "@/app/api/v1/files/place";
import { fileMoveSchema } from "@/lib/api/endpoints/dateiablage";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import type {
  AttachedRefusal,
  MoveFilesRefusal,
  MoveFilesRequest,
} from "@/lib/files";
import { FILE_MOVE_MAX_TOTAL } from "@/lib/files/rules";

const toRequest = (
  body: z.output<typeof fileMoveSchema>,
): MoveFilesRequest => ({
  files: body.files,
  folders: body.folders,
  target: { ...namedFilePlace(body)!, folderId: body.folderId },
  from: body.from && {
    placeId: namedFilePlace(body.from)!.id,
    folderId: body.from.folderId,
  },
});

export const parseMove = async (request: Request) =>
  toRequest(await parseBody(fileMoveSchema, request));

export function throwMoveRefusal(
  refusal:
    | AttachedRefusal
    | { status: Exclude<MoveFilesRefusal["status"], "attached"> },
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound("One of the files and folders does not exist.");
    case "forbidden":
      throw errors.forbidden(
        "The account may not edit where one of the files and folders lies.",
      );
    case "place_not_found":
      throw errors.notFound("There is no such place.");
    case "place_forbidden":
      throw errors.forbidden("The account may not edit in the target place.");
    case "copy_only":
      throw errors.copyOnly(
        "Copy the files and folders with POST /api/v1/files/copy, or ask whoever manages their place to move them. Files in the trash are restored in their own place first.",
      );
    case "archived":
      throw errors.conflict(
        "An archived place takes no file, and an archived base keeps those it has.",
        "place",
        "Bring the place back first.",
      );
    case "unknown_folder":
      throw errors.invalidRequest(
        "Not a folder of the target place.",
        "folderId",
      );
    case "cycle":
      throw errors.conflict(
        "The folder would lie in itself, directly or through other folders.",
        "folderId",
        "Choose another folder.",
      );
    case "too_deep":
      throw tooDeep("folderId");
    case "too_many":
      throw errors.conflict(
        `Nothing was changed. More than ${FILE_MOVE_MAX_TOTAL} files and folders would go to another place at once.`,
        "folders",
        "Move what is in the folders in several steps.",
      );
    case "elsewhere":
      throw errors.conflict(
        "Nothing was changed. One of the files and folders has been moved in the meantime.",
        "from",
      );
    case "attached":
      throw errors.fileAttached(
        refusal.tasks.map(({ id, isInTrash }) => ({ id, isInTrash })),
        refusal.total,
      );
  }
}
