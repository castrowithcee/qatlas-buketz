import { parseMove, throwMoveRefusal } from "@/app/api/v1/files/move/request";
import { apiRoute } from "@/lib/api/route";
import { previewFileMove } from "@/lib/files";

export const dynamic = "force-dynamic";

// A POST only because of the lists of ids.
export const POST = apiRoute(
  { access: "any", idempotent: false },
  async ({ request, auth }) => {
    const result = await previewFileMove(auth.actor, await parseMove(request));
    if (result.status !== "ok") return throwMoveRefusal(result);
    const { files, folders, newReaders, losesAccess, usages } = result;
    return Response.json({
      files,
      folders,
      newReaders: newReaders.map(({ roleName, ...reader }) => ({
        ...reader,
        role: roleName,
      })),
      losesAccess,
      usages,
    });
  },
);
