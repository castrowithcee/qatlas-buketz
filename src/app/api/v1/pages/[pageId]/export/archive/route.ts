import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { pageArchiveQuerySchema } from "@/lib/api/endpoints/uebernahme";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { answerDownload } from "@/app/api/v1/workspaces/[workspaceId]/export/answer";
import { exportPageArchive } from "@/lib/export";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { pageId } = parseInput(pageParamsSchema, context.params, "parameter");
  const { subpages } = parseQuery(
    pageArchiveQuerySchema,
    new URL(context.request.url),
  );
  return answerDownload(context.request, "application/zip", (options) =>
    exportPageArchive(
      context.auth.actor,
      { kind: subpages === "true" ? "tree" : "page", pageId },
      options,
    ),
  );
});
