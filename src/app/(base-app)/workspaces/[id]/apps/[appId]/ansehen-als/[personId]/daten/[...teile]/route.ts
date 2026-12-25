import type { NextRequest } from "next/server";
import {
  appEntryContent,
  appEntryList,
  appFileContent,
  appViewChart,
  appViewSummary,
} from "@/app/api/v1/apps/entries";
import { ApiError, errorResponse, errors } from "@/lib/api/errors";
import { managesAppIn } from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/shared";

export const dynamic = "force-dynamic";

/** As the API names what it reads of an app. */
const PARTS =
  /^pages\/([^/]+)(?:\/blocks\/([^/]+))?\/(?:(entries|entries\/summary|chart)|entries\/([^/]+)(?:\/files\/([^/]+)\/content)?)$/;

function read(
  request: Request,
  actor: Actor,
  appId: string,
  personId: string,
  path: string,
): Promise<Response> {
  const [, pageId, blockId, what, entryId, fileId] = PARTS.exec(path) ?? [];
  if (!pageId) throw errors.notFound();
  const place = { appId, pageId };
  const at = { ...place, blockId: blockId ?? null };
  if (what === "entries") return appEntryList(request, actor, at, personId);
  if (entryId && fileId) {
    return appFileContent(request, actor, at, entryId, fileId, personId);
  }
  if (entryId && !blockId) {
    return appEntryContent(actor, place, entryId, personId);
  }
  if (!what || !blockId) throw errors.notFound();
  const answer = what === "chart" ? appViewChart : appViewSummary;
  return answer(request, actor, { ...place, blockId }, personId);
}

/**
 * What the pages of an app load with the eyes of a person. Beside the pages and not in the API, because it is for a
 * session alone and never for a token. It only reads: the choice is a part of this address, and nothing below it takes a
 * change. The database judges with every request whether the account may look at this person.
 */
export async function GET(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{
      id: string;
      appId: string;
      personId: string;
      teile: string[];
    }>;
  },
): Promise<Response> {
  const { id, appId, personId, teile } = await params;
  try {
    const actor = await getSessionActor(request.headers);
    if (!actor) throw errors.unauthenticated();
    if (!UUID.test(personId) || !(await managesAppIn(actor, id, appId))) {
      throw errors.notFound();
    }
    const path = teile.join("/");
    const response = await read(request, actor, appId, personId, path);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error.init);
    throw error;
  }
}
