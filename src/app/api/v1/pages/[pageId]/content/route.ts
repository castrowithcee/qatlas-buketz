import {
  pageContentQuerySchema,
  pageContentWriteQuerySchema,
  pageParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { CONTENT_HEADERS, converting } from "@/app/api/v1/pages/content-answer";
import { contentWrites } from "@/app/api/v1/pages/content-writes";
import { prepareContent, readPageContent, storeContent } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { format, section } = parseQuery(
      pageContentQuerySchema,
      new URL(request.url),
    );
    const page = await converting(
      readPageContent(auth.actor, pageId, format, { section }),
    );
    if (!page) throw errors.notFound();
    return new Response(page.body, {
      headers: { ...CONTENT_HEADERS[format], ETag: `"${page.revision}"` },
    });
  },
);

export const { PUT, POST } = contentWrites({
  replaceQuery: pageContentWriteQuerySchema,
  prepare: prepareContent,
  store: storeContent,
});
