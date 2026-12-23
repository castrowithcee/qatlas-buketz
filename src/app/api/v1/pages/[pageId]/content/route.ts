import type { z } from "zod";
import {
  MARKDOWN_MEDIA_TYPE,
  pageContentInsertQuerySchema,
  pageContentInsertSchema,
  pageContentQuerySchema,
  pageContentSchema,
  pageContentWriteQuerySchema,
  pageParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute, type ApiContext } from "@/lib/api/route";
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
  type PreparedChange,
} from "@/lib/pages";
import { PAGE_HTML_HEADERS } from "@/lib/pages/format/html-headers";

export const dynamic = "force-dynamic";

type WriteInput = Parameters<typeof prepareContent>[2];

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
    const { format, section } = parseQuery(
      pageContentQuerySchema,
      new URL(request.url),
    );
    const page = await converting(
      readPageContent(auth.actor, pageId, format, { section }),
    );
    if (!page) throw errors.notFound();
    return new Response(page.body, {
      headers: { ...HEADERS[format], ETag: `"${page.revision}"` },
    });
  },
);

/** The content and its revision, from a Markdown body with If-Match or from JSON. */
async function readContent<
  S extends z.ZodType<z.output<typeof pageContentInsertSchema>>,
>(request: Request, schema: S) {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim();
  if (type?.toLowerCase() !== MARKDOWN_MEDIA_TYPE) {
    const body = await parseBody(schema, request);
    return {
      markdown: body.content,
      revision: requestedVersion(request, body.revision, "revision"),
      body,
    };
  }
  const revision = requestedVersion(request, undefined, "revision");
  try {
    // fatal: bytes that are no UTF-8 are refused instead of being replaced silently.
    const markdown = new TextDecoder("utf-8", { fatal: true }).decode(
      await request.arrayBuffer(),
    );
    return { markdown, revision, body: undefined };
  } catch {
    throw errors.invalidRequest("The body is not valid UTF-8.", "content");
  }
}

/** Every write of the content: what `input` makes of the request is prepared and then stored. */
const preparing = (input: (request: Request) => Promise<WriteInput>) => ({
  access: "any" as const,
  prepare: async ({ request, auth, params }: ApiContext) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const result = await converting(
      prepareContent(auth.actor, pageId, await input(request)),
    );
    return result.status === "prepared"
      ? { pageId, change: result.prepared }
      : throwContentRefusal(result);
  },
});

async function store(
  { auth }: ApiContext,
  { pageId, change }: { pageId: string; change: PreparedChange },
) {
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
}

const replace = preparing(async (request) => {
  const { allow_loss: allowLoss = [], section } = parseQuery(
    pageContentWriteQuerySchema,
    new URL(request.url),
  );
  const { markdown, revision, body } = await readContent(
    request,
    pageContentSchema,
  );
  return {
    markdown,
    revision,
    section,
    allowLoss: [...allowLoss, ...(body?.allow_loss ?? [])],
  };
});

const insert = preparing(async (request) => {
  const { position } = parseQuery(
    pageContentInsertQuerySchema,
    new URL(request.url),
  );
  const { markdown, revision } = await readContent(
    request,
    pageContentInsertSchema,
  );
  return { markdown, revision, position };
});

export const PUT = apiRoute(replace, store);
export const POST = apiRoute(insert, store);
