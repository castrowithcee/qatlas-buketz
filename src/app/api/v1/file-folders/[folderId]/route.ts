import { throwFolderRefusal } from "@/app/api/v1/file-folders/answer";
import {
  fileFolderChangeSchema,
  fileFolderParamsSchema,
} from "@/lib/api/endpoints/dateiablage";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import { deleteFileFolder, getFileFolder, renameFileFolder } from "@/lib/files";

export const dynamic = "force-dynamic";

const folderOf = ({ params }: ApiContext) =>
  parseInput(fileFolderParamsSchema, params, "parameter").folderId;

export const GET = apiRoute({ access: "any" }, async (context) => {
  const folder = await getFileFolder(context.auth.actor, folderOf(context));
  if (!folder) throw errors.notFound();
  return Response.json(folder);
});

export const PATCH = apiRoute({ access: "any" }, async (context) => {
  const { request, auth } = context;
  const folderId = folderOf(context);
  const { name, version } = await parseBody(fileFolderChangeSchema, request);
  const result = await renameFileFolder(auth.actor, folderId, {
    name,
    version: requestedVersion(request, version),
  });
  switch (result.status) {
    case "renamed":
      return Response.json({ ...result.folder, before: result.before });
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    default:
      return throwFolderRefusal(result);
  }
});

export const DELETE = apiRoute({ access: "any" }, async (context) => {
  const result = await deleteFileFolder(context.auth.actor, folderOf(context));
  switch (result.status) {
    case "deleted":
      return Response.json(result.folder);
    case "not_empty":
      throw errors.conflict(
        "The folder is not empty.",
        undefined,
        "Move or delete what is in it first.",
      );
    default:
      return throwFolderRefusal(result);
  }
});
