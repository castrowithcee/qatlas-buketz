import { fileFolderCreationSchema } from "@/lib/api/endpoints/dateiablage";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import type { ApiContext } from "@/lib/api/route";
import { createFileFolder, type FilePlace } from "@/lib/files";
import { FOLDER_MAX_DEPTH } from "@/lib/files/rules";

export function throwFolderRefusal(
  refusal:
    | { status: "not_found" | "forbidden" | "archived" }
    | { status: "invalid"; field: string; message: string },
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this place.");
    case "archived":
      throw errors.conflict(
        "An archived base keeps its files and folders as they are.",
        "place",
        "Bring the base back first.",
      );
    case "invalid":
      throw errors.invalidRequest(refusal.message, refusal.field);
  }
}

export const tooDeep = (field: string) =>
  errors.conflict(
    `Nothing was changed. A folder lies at most ${FOLDER_MAX_DEPTH} folders deep.`,
    field,
    "Choose a folder further up.",
  );

/** The creation of a folder, the same for each kind of place. */
export async function createPlaceFolder(
  { request, auth }: ApiContext,
  place: FilePlace,
): Promise<Response> {
  const input = await parseBody(fileFolderCreationSchema, request);
  const result = await createFileFolder(auth.actor, place, input);
  switch (result.status) {
    case "created":
      return Response.json(result.folder, { status: 201 });
    case "archived":
      throw errors.conflict(
        "An archived place takes no folder.",
        "place",
        "Bring the place back first.",
      );
    case "unknown_parent":
      throw errors.invalidRequest("Not a folder of this place.", "parentId");
    case "too_deep":
      throw tooDeep("parentId");
    default:
      return throwFolderRefusal(result);
  }
}
