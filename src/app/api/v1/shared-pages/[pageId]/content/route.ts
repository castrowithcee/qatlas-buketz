import { converting, CONTENT_HEADERS } from "@/app/api/v1/pages/content-answer";
import { sharedContentQuerySchema } from "@/lib/api/endpoints/geteilte-seiten";
import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { readSharedPageContent } from "@/lib/shares";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { format } = parseQuery(
      sharedContentQuerySchema,
      new URL(request.url),
    );
    const content = await converting(
      readSharedPageContent(auth.actor, pageId, format),
    );
    if (!content) throw errors.notFound();
    const { body, revision } = content;
    return new Response(body, {
      headers: {
        ...CONTENT_HEADERS[format],
        ...(revision !== null && { ETag: `"${revision}"` }),
      },
    });
  },
);
