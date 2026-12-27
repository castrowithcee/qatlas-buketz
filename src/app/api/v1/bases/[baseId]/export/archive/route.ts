import { answerDownload } from "@/app/api/v1/workspaces/[workspaceId]/export/answer";
import { baseParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { exportBase } from "@/lib/export";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ request, auth, params }) => {
  const { baseId } = parseInput(baseParamsSchema, params, "parameter");
  const exported = { of: "base_archive", id: baseId } as const;
  return answerDownload(
    request,
    "application/zip",
    auth.actor,
    exported,
    (options) => exportBase(auth.actor, baseId, options),
  );
});
