import { countItems } from "@/app/api/v1/files/items";
import { versionDeletionSchema } from "@/lib/api/endpoints/dateiaufraeumen";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { deleteOldFileVersions } from "@/lib/files";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any", changes: countItems },
  async ({ request, auth }) => {
    const { files } = await parseBody(versionDeletionSchema, request);
    const result = await deleteOldFileVersions(auth.actor, files);
    if (result.status === "invalid") {
      throw errors.invalidRequest("These files cannot be changed.", "files");
    }
    return Response.json({ deleted: result.deleted, kept: result.kept });
  },
);
