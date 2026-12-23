import {
  pageVersionContentQuerySchema,
  pageVersionParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { CONTENT_HEADERS, converting } from "@/app/api/v1/pages/content-answer";
import { throwVersionRefusal } from "@/app/api/v1/pages/refusal";
import { readPageVersion } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId, number } = parseInput(
      pageVersionParamsSchema,
      params,
      "parameter",
    );
    const { format } = parseQuery(
      pageVersionContentQuerySchema,
      new URL(request.url),
    );
    const result = await converting(
      readPageVersion(auth.actor, pageId, number, format),
    );
    if (result.status !== "ok") return throwVersionRefusal(result);
    return new Response(result.body, { headers: CONTENT_HEADERS[format] });
  },
);
