import { answerDownload } from "@/app/api/v1/workspaces/[workspaceId]/export/answer";
import { baseParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { exportBase } from "@/lib/export";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { baseId } = parseInput(baseParamsSchema, context.params, "parameter");
  return answerDownload(context.request, "application/zip", (options) =>
    exportBase(context.auth.actor, baseId, options),
  );
});
