import { throwFolderRefusal } from "@/app/api/v1/file-folders/answer";
import { fileChangeSchema } from "@/lib/api/endpoints/dateiablage";
import {
  FILE_FIELDS,
  fileParamsSchema,
  fileQuerySchema,
} from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { parseQuery, selectFields } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { getFile, renameFile, type FileField } from "@/lib/files";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { fileId } = parseInput(fileParamsSchema, params, "parameter");
    const { fields } = parseQuery(fileQuerySchema, new URL(request.url));
    const file = await getFile(
      auth.actor,
      fileId,
      selectFields(fields, FILE_FIELDS) as FileField[],
    );
    if (!file) throw errors.notFound();
    return Response.json(file);
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { fileId } = parseInput(fileParamsSchema, params, "parameter");
    const body = await parseBody(fileChangeSchema, request);
    const result = await renameFile(auth.actor, fileId, body);
    switch (result.status) {
      case "renamed":
        return Response.json({ ...result.file, before: result.before });
      case "name_conflict":
        throw errors.conflict(
          "The file was renamed or moved in the meantime.",
          "currentName",
          "Read the file again and send its name as 'currentName'.",
        );
      default:
        return throwFolderRefusal(result);
    }
  },
);
