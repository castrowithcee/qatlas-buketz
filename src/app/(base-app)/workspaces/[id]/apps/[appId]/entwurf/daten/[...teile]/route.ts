import type { NextRequest } from "next/server";
import { fileContentResponse } from "@/app/api/v1/files/content-answer";
import {
  appEntriesQuery,
  appEntryListQuerySchema,
  appViewSummaryQuerySchema,
} from "@/lib/api/endpoints/app-entries";
import { fileContentQuerySchema } from "@/lib/api/endpoints/dateien";
import { ApiError, errorResponse, errors } from "@/lib/api/errors";
import {
  formattedResponse,
  invalidCursor,
  listResponse,
  parseQuery,
} from "@/lib/api/query";
import { sealer } from "@/lib/api/seal";
import {
  getDraftEntry,
  getDraftFile,
  listDraftEntries,
  readDraftChart,
  summarizeDraftView,
  type DraftTarget,
} from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import type { BaseEntryCursor } from "@/lib/bases";
import type { InvalidQuery } from "@/lib/bases/entry-filter";

export const dynamic = "force-dynamic";

/** As the API names what it reads of an app. */
const PARTS =
  /^pages\/([^/]+)(?:\/blocks\/([^/]+))?\/(?:(entries|entries\/summary|chart)|entries\/([^/]+)(?:\/files\/([^/]+)\/content)?)$/;

const { seal, unseal } = sealer("qatlas-one app draft entries cursor");

const refusal = ({ field, message }: InvalidQuery) =>
  field === "cursor" ? invalidCursor() : errors.invalidRequest(message, field);

async function entries(
  request: Request,
  actor: Actor,
  target: DraftTarget,
): Promise<Response> {
  // The answer always holds every member, so fields is read and ignored.
  const { limit, cursor, ...sent } = parseQuery(
    appEntryListQuerySchema,
    new URL(request.url),
  );
  const query = appEntriesQuery(sent);
  const bound = JSON.stringify([actor.accountId, target, query]);
  const opened =
    cursor === undefined
      ? null
      : unseal(Buffer.from(cursor, "base64url"), bound);
  if (cursor !== undefined && opened === null) throw invalidCursor();
  const page = await listDraftEntries(actor, target, {
    ...query,
    limit,
    after: opened === null ? null : (JSON.parse(opened) as BaseEntryCursor),
  });
  if (page.status === "not_found") throw errors.notFound();
  if (page.status === "invalid") throw refusal(page);
  return listResponse(
    request,
    page.items,
    page.next && seal(JSON.stringify(page.next), bound).toString("base64url"),
  );
}

async function read(
  request: Request,
  actor: Actor,
  app: { workspaceId: string; appId: string },
  path: string,
): Promise<Response> {
  const [, pageId, blockId, what, entryId, fileId] = PARTS.exec(path) ?? [];
  if (!pageId) throw errors.notFound();
  const place = { ...app, pageId };
  const target = { ...place, blockId: blockId ?? null };
  if (what === "entries") return entries(request, actor, target);
  if (entryId && fileId) {
    const { disposition } = parseQuery(
      fileContentQuerySchema,
      new URL(request.url),
    );
    const file = await getDraftFile(actor, target, entryId, fileId);
    if (!file) throw errors.notFound();
    return fileContentResponse(
      request,
      file,
      `"${file.sha256}"`,
      disposition === "inline",
    );
  }
  if (entryId && !blockId) {
    const entry = await getDraftEntry(actor, place, entryId);
    if (!entry) throw errors.notFound();
    return Response.json(entry);
  }
  if (!what || !blockId) throw errors.notFound();
  const { filter, q } = parseQuery(
    appViewSummaryQuerySchema,
    new URL(request.url),
  );
  const answer = what === "chart" ? readDraftChart : summarizeDraftView;
  const found = await answer(actor, { ...place, blockId }, { filter, q });
  if (found.status === "not_found") throw errors.notFound();
  if (found.status === "invalid") throw refusal(found);
  const body: Record<string, unknown> = { ...found };
  delete body.status;
  return formattedResponse(request, body);
}

/**
 * What the pages of the editor of an app load of its stored draft. Beside the pages and not in the API, because it is for
 * a session alone and never for a token. It only reads.
 */
export async function GET(
  request: NextRequest,
  {
    params,
  }: { params: Promise<{ id: string; appId: string; teile: string[] }> },
): Promise<Response> {
  const { id, appId, teile } = await params;
  try {
    const actor = await getSessionActor(request.headers);
    if (!actor) throw errors.unauthenticated();
    const response = await read(
      request,
      actor,
      { workspaceId: id, appId },
      teile.join("/"),
    );
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error.init);
    throw error;
  }
}
