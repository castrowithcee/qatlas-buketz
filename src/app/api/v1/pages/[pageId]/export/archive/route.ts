import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { pageArchiveQuerySchema } from "@/lib/api/endpoints/uebernahme";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { answerDownload } from "@/app/api/v1/workspaces/[workspaceId]/export/answer";
import { exportPageArchive } from "@/lib/export";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ request, auth, params }) => {
  const { pageId } = parseInput(pageParamsSchema, params, "parameter");
  const { subpages } = parseQuery(pageArchiveQuerySchema, new URL(request.url));
  const withSubpages = subpages === "true";
  const exported = {
    of: withSubpages ? "page_tree" : "page_archive",
    id: pageId,
  } as const;
  return answerDownload(
    request,
    "application/zip",
    auth.actor,
    exported,
    (options) =>
      exportPageArchive(
        auth.actor,
        { kind: withSubpages ? "tree" : "page", pageId },
        options,
      ),
  );
});
