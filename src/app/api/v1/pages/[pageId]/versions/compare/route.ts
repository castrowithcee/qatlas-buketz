import {
  pageParamsSchema,
  pageVersionCompareQuerySchema,
} from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { CONTENT_HEADERS, converting } from "@/app/api/v1/pages/content-answer";
import { throwVersionRefusal } from "@/app/api/v1/pages/refusal";
import { comparePageVersions } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { from, to, unchanged } = parseQuery(
      pageVersionCompareQuerySchema,
      new URL(request.url),
    );
    const result = await converting(
      comparePageVersions(auth.actor, pageId, from, to, {
        unchanged: unchanged === "true",
      }),
    );
    if (result.status !== "ok") return throwVersionRefusal(result);
    return new Response(result.body, { headers: CONTENT_HEADERS.json });
  },
);
