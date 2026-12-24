import type { z } from "zod";
import {
  MARKDOWN_MEDIA_TYPE,
  pageContentInsertQuerySchema,
  pageContentInsertSchema,
  pageContentSchema,
  pageParamsSchema,
  type pageContentWriteQuerySchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import type { Actor } from "@/lib/auth/actor";
import type {
  prepareContent,
  PreparedChange,
  StoreContentResult,
} from "@/lib/pages";
import { converting, reportNotes, throwContentRefusal } from "./content-answer";

type WriteInput = Parameters<typeof prepareContent>[2];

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

/**
 * PUT and POST for the content of a page: what they make of the request is prepared and then stored.
 * `replaceQuery` is the query of PUT.
 */
export function contentWrites({
  replaceQuery,
  prepare,
  store,
  refuse = throwContentRefusal,
}: {
  replaceQuery: z.ZodType<z.output<typeof pageContentWriteQuerySchema>>;
  prepare: (
    actor: Actor,
    pageId: string,
    input: WriteInput,
  ) => ReturnType<typeof prepareContent>;
  store: (
    actor: Actor,
    pageId: string,
    change: PreparedChange,
  ) => Promise<StoreContentResult>;
  refuse?: typeof throwContentRefusal;
}) {
  const preparing = (input: (request: Request) => Promise<WriteInput>) => ({
    access: "any" as const,
    prepare: async ({ request, auth, params }: ApiContext) => {
      const { pageId } = parseInput(pageParamsSchema, params, "parameter");
      const result = await converting(
        prepare(auth.actor, pageId, await input(request)),
      );
      return result.status === "prepared"
        ? { pageId, change: result.prepared }
        : refuse(result);
    },
  });

  async function answer(
    { auth }: ApiContext,
    { pageId, change }: { pageId: string; change: PreparedChange },
  ) {
    const result = await converting(store(auth.actor, pageId, change));
    if (result.status !== "stored") return refuse(result);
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
      replaceQuery,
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

  return { PUT: apiRoute(replace, answer), POST: apiRoute(insert, answer) };
}
