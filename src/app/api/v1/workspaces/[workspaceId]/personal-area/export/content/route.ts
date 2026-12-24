import { fileContentResponse } from "@/app/api/v1/files/content-answer";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getPersonalExportDownload } from "@/lib/export";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const found = await getPersonalExportDownload(auth.actor, workspaceId);
    if (!found) throw errors.notFound();
    return fileContentResponse(request, found.file, `"${found.id}"`, false);
  },
);
