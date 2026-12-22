import {
  MARKDOWN_MEDIA_TYPE,
  pageContentSchema,
  pageParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwPageRefusal } from "@/app/api/v1/pages/refusal";
import { changePage, getPageContent } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { pageId } = parseInput(pageParamsSchema, params, "parameter");
  const page = await getPageContent(auth.actor, pageId);
  if (!page) throw errors.notFound();
  return new Response(page.content, {
    headers: {
      "Content-Type": `${MARKDOWN_MEDIA_TYPE}; charset=utf-8`,
      ETag: `"${page.version}"`,
      // A browser must not guess HTML from content that others wrote.
      "X-Content-Type-Options": "nosniff",
    },
  });
});

/** The content and its version, from a Markdown body with If-Match or from JSON. */
async function readContent(request: Request) {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim();
  if (type?.toLowerCase() !== MARKDOWN_MEDIA_TYPE) {
    const { version, content } = await parseBody(pageContentSchema, request);
    return { content, version: requestedVersion(request, version) };
  }
  const version = requestedVersion(request);
  try {
    // fatal: bytes that are no UTF-8 are refused instead of being replaced silently.
    const content = new TextDecoder("utf-8", { fatal: true }).decode(
      await request.arrayBuffer(),
    );
    return { content, version };
  } catch {
    throw errors.invalidRequest("The body is not valid UTF-8.", "content");
  }
}

export const PUT = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const result = await changePage(
      auth.actor,
      pageId,
      await readContent(request),
    );
    switch (result.status) {
      case "changed":
        return Response.json(result.page);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwPageRefusal(result);
    }
  },
);
