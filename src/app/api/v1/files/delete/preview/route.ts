import { parseDeletion, throwTrashRefusal } from "@/app/api/v1/files/trash";
import { apiRoute } from "@/lib/api/route";
import { previewFileDeletion } from "@/lib/files";

export const dynamic = "force-dynamic";

// A POST only because of the list of ids.
export const POST = apiRoute(
  { access: "any", idempotent: false },
  async ({ request, auth }) => {
    const wanted = await parseDeletion(request);
    const result = await previewFileDeletion(auth.actor, wanted);
    if (result.status !== "ok") return throwTrashRefusal(result);
    const { files, usages, restorableUntil } = result;
    return Response.json({ files, usages, restorableUntil });
  },
);
