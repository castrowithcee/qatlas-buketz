import { pageVersionContentQuerySchema } from "@/lib/api/endpoints/projektwissen";
import { templatePartParamsSchema } from "@/lib/api/endpoints/templates";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { CONTENT_HEADERS, converting } from "@/app/api/v1/pages/content-answer";
import { throwPartRefusal } from "@/app/api/v1/templates/refusal";
import { readTemplatePage } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { templateId, partId } = parseInput(
      templatePartParamsSchema,
      params,
      "parameter",
    );
    const { format } = parseQuery(
      pageVersionContentQuerySchema,
      new URL(request.url),
    );
    const result = await converting(
      readTemplatePage(auth.actor, templateId, partId, format),
    );
    if (result.status !== "ok") return throwPartRefusal(result);
    return new Response(result.body, { headers: CONTENT_HEADERS[format] });
  },
);
