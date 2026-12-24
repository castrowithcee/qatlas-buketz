import { countItems } from "@/app/api/v1/files/items";
import { parseRestoration, throwTrashRefusal } from "@/app/api/v1/files/trash";
import { apiRoute } from "@/lib/api/route";
import { restoreFiles } from "@/lib/files";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any", changes: countItems },
  async ({ request, auth }) => {
    const { files, target } = await parseRestoration(request);
    const result = await restoreFiles(auth.actor, files, target);
    if (result.status !== "restored") return throwTrashRefusal(result);
    return Response.json({
      data: result.files.map(({ id, name, placeKind, placeId, folderId }) => ({
        id,
        name,
        projectId: placeKind === "project" ? placeId : null,
        teamspaceId: placeKind === "teamspace" ? placeId : null,
        personalId: placeKind === "personal" ? placeId : null,
        folderId,
      })),
    });
  },
);
