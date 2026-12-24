import { countItems } from "@/app/api/v1/files/items";
import { placeIds } from "@/app/api/v1/files/place";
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
          ...placeIds(from),
          folderId: from.folderId,
        },
      })),
    });
  },
);
