import type { NextRequest } from "next/server";
import { getSessionActor } from "@/lib/auth/access";
import { loadEmbedded } from "./load";
import { QUERY_PARAM, PAGE_PARAM, SHOWN_VIEW_PARAM } from "./request";

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * What the block of one base on a page shows. Not a Server Action, because those run one after the other and
 * cannot be aborted.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; baseId: string }> },
): Promise<Response> {
  const { id, baseId } = await params;
  const actor = await getSessionActor(request.headers);
  if (!actor) return answer({ error: "unauthorized" }, 401);
  const { searchParams } = request.nextUrl;
  const found = await loadEmbedded(
    actor,
    searchParams.get(PAGE_PARAM) ?? "",
    { baseId, viewId: searchParams.get(SHOWN_VIEW_PARAM) ?? undefined },
    searchParams.get(QUERY_PARAM),
  );
  // The same without access and when the base belongs to another workspace than the address says.
  return found?.base.workspaceId === id
    ? answer(found)
    : answer({ error: "not_found" }, 404);
}
