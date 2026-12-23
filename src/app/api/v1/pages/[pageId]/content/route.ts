import {
  MARKDOWN_MEDIA_TYPE,
  pageContentQuerySchema,
  pageContentSchema,
  pageContentWriteQuerySchema,
  pageParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  converting,
  reportNotes,
  throwContentRefusal,
} from "@/app/api/v1/pages/content-answer";
import {
  prepareContent,
  readPageContent,
  storeContent,
  type ContentFormat,
} from "@/lib/pages";
import { PAGE_HTML_HEADERS } from "@/lib/pages/format/html-headers";

export const dynamic = "force-dynamic";

// A browser must not guess HTML from content that others wrote.
const headersOf = (type: string) => ({
  "Content-Type": type,
  "X-Content-Type-Options": "nosniff",
});
const HEADERS: Record<ContentFormat, Record<string, string>> = {
  markdown: headersOf(`${MARKDOWN_MEDIA_TYPE}; charset=utf-8`),
  html: PAGE_HTML_HEADERS,
  json: headersOf("application/json"),
};

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { format } = parseQuery(pageContentQuerySchema, new URL(request.url));
    const page = await converting(readPageContent(auth.actor, pageId, format));
    if (!page) throw errors.notFound();
    return new Response(page.body, {
      headers: { ...HEADERS[format], ETag: `"${page.revision}"` },
    });
  },
);

/** The content, its revision and what may get lost, from a Markdown body with If-Match or from JSON. */
async function readContent(request: Request) {
  const { allow_loss: allowLoss = [] } = parseQuery(
    pageContentWriteQuerySchema,
    new URL(request.url),
  );
  const type = request.headers.get("content-type")?.split(";")[0]?.trim();
  if (type?.toLowerCase() !== MARKDOWN_MEDIA_TYPE) {
    const body = await parseBody(pageContentSchema, request);
    return {
      markdown: body.content,
      revision: requestedVersion(request, body.revision, "revision"),
      allowLoss: [...allowLoss, ...(body.allow_loss ?? [])],
    };
  }
  const revision = requestedVersion(request, undefined, "revision");
  try {
    // fatal: bytes that are no UTF-8 are refused instead of being replaced silently.
    const markdown = new TextDecoder("utf-8", { fatal: true }).decode(
      await request.arrayBuffer(),
    );
    return { markdown, revision, allowLoss };
  } catch {
    throw errors.invalidRequest("The body is not valid UTF-8.", "content");
  }
}

export const PUT = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { pageId } = parseInput(pageParamsSchema, params, "parameter");
      const result = await converting(
        prepareContent(auth.actor, pageId, await readContent(request)),
      );
      return result.status === "prepared"
        ? { pageId, change: result.prepared }
        : throwContentRefusal(result);
    },
  },
  async ({ auth }, { pageId, change }) => {
    const result = await converting(storeContent(auth.actor, pageId, change));
    if (result.status !== "stored") return throwContentRefusal(result);
    return Response.json({
      revision: result.revision,
      blocks: change.changes.map(({ id, type, change }) => ({
        id,
        type,
        change,
      })),
      merged: result.merged,
      ...reportNotes(change),
    });
  },
);
