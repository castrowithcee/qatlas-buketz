import {
  MARKDOWN_MEDIA_TYPE,
  pageParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { converting } from "@/app/api/v1/pages/content-answer";
import {
  auditDownload,
  downloadHeaders,
} from "@/app/api/v1/projects/[projectId]/export/download";
import { exportPage } from "@/lib/export";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const file = await converting(exportPage(auth.actor, pageId));
    if (!file) throw errors.notFound();
    await auditDownload(request, auth.actor, { of: "page", id: pageId });
    return new Response(new Uint8Array(file.body), {
      headers: downloadHeaders(
        `${MARKDOWN_MEDIA_TYPE}; charset=utf-8`,
        file.fileName,
      ),
    });
  },
);
