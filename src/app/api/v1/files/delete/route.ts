import { countItems } from "@/app/api/v1/files/items";
import { parseDeletion, throwTrashRefusal } from "@/app/api/v1/files/trash";
import { apiRoute } from "@/lib/api/route";
import { deleteFiles } from "@/lib/files";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any", changes: countItems },
  async ({ request, auth }) => {
    const files = await parseDeletion(request);
    const result = await deleteFiles(auth.actor, files);
    if (result.status !== "deleted") return throwTrashRefusal(result);
    return Response.json({ data: result.files });
  },
);
