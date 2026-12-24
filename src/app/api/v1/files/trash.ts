import { targetPlace } from "@/app/api/v1/pages/place";
import { throwMoveRefusal } from "@/app/api/v1/files/move/request";
import {
  FILE_TRASH_RESPONSE_FIELDS,
  fileDeletionSchema,
  fileRestorationSchema,
  fileTrashCursorSchema,
  fileTrashListQuerySchema,
} from "@/lib/api/endpoints/dateipapierkorb";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import {
  listTrashedFiles,
  type FileDeletionRefusal,
  type FilePlace,
  type FileRestorationRefusal,
} from "@/lib/files";
import { FILE_MOVE_MAX_ITEMS } from "@/lib/files/rules";

export const parseDeletion = async (request: Request) =>
  (await parseBody(fileDeletionSchema, request)).files;

export async function parseRestoration(
  request: Request,
): Promise<{ files: string[]; target: FilePlace | undefined }> {
  const { files, ...place } = await parseBody(fileRestorationSchema, request);
  const isElsewhere = place.projectId ?? place.teamspaceId;
  return { files, target: isElsewhere ? targetPlace(place) : undefined };
}

export function throwTrashRefusal(
  refusal: FileDeletionRefusal | FileRestorationRefusal,
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound("One of the files does not exist there.");
    case "too_many":
      throw errors.invalidRequest(
        `Send 1 to ${FILE_MOVE_MAX_ITEMS} files.`,
        "files",
      );
    case "elsewhere":
      throw errors.conflict(
        "Nothing was changed. One of the files has been moved to another place just now.",
        "files",
      );
    default:
      return throwMoveRefusal(refusal);
  }
}

/** The trash of the files of a project or teamspace. */
export async function listPlaceFileTrash(
  { request, auth }: ApiContext,
  place: FilePlace,
): Promise<Response> {
  const { limit, cursor, fields } = parseQuery(
    fileTrashListQuerySchema,
    new URL(request.url),
  );
  const page = await listTrashedFiles(auth.actor, place, {
    limit,
    after: cursor ? decodeCursor(cursor, fileTrashCursorSchema) : null,
  });
  switch (page.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this place.");
  }
  const selected = selectFields(fields, FILE_TRASH_RESPONSE_FIELDS);
  return listResponse(
    request,
    page.items.map((item) => project(item, selected)),
    page.next && encodeCursor(page.next),
  );
}
