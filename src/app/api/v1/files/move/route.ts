import { apiRoute, type ApiContext } from "@/lib/api/route";
import { moveFiles } from "@/lib/files";
import { FILE_MOVE_MAX_ITEMS } from "@/lib/files/rules";
import { parseMove, throwMoveRefusal } from "./request";

export const dynamic = "force-dynamic";

/** One change per named file and folder. What is wrong with the call is found and refused later. */
async function countItems({ request }: ApiContext): Promise<number> {
  try {
    const { files = [], folders = [] } = await request.clone().json();
    const count = files.length + folders.length;
    return Number.isInteger(count)
      ? Math.min(Math.max(count, 1), FILE_MOVE_MAX_ITEMS)
      : 1;
  } catch {
    return 1;
  }
}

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
          folderId: from.folderId,
        },
      })),
    });
  },
);
