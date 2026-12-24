import { countItems } from "@/app/api/v1/files/items";
import { apiRoute } from "@/lib/api/route";
import { moveFiles } from "@/lib/files";
import { parseMove, throwMoveRefusal } from "./request";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any", changes: countItems },
  async ({ request, auth }) => {
    const result = await moveFiles(auth.actor, await parseMove(request));
    if (result.status !== "moved") return throwMoveRefusal(result);
    const { items, files, folders } = result;
    return Response.json({
      files,
      folders,
      moved: items.map(({ kind, id, from }) => ({
        kind,
        id,
        from: {
          projectId: from.kind === "project" ? from.id : null,
          teamspaceId: from.kind === "teamspace" ? from.id : null,
          personalId: from.kind === "personal" ? from.id : null,
          folderId: from.folderId,
        },
      })),
    });
  },
);
