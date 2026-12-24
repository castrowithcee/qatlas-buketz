import { parseRestoration, throwTrashRefusal } from "@/app/api/v1/files/trash";
import { apiRoute } from "@/lib/api/route";
import { previewFileRestoration } from "@/lib/files";

export const dynamic = "force-dynamic";

// A POST only because of the list of ids.
export const POST = apiRoute(
  { access: "any", idempotent: false },
  async ({ request, auth }) => {
    const wanted = await parseRestoration(request);
    const result = await previewFileRestoration(
      auth.actor,
      wanted.files,
      wanted.target,
    );
    if (result.status !== "ok") return throwTrashRefusal(result);
    const { files, newReaders, losesAccess, usages } = result;
    return Response.json({
      files,
      newReaders: newReaders.map(({ roleName, ...reader }) => ({
        ...reader,
        role: roleName,
      })),
      losesAccess,
      usages,
    });
  },
);
