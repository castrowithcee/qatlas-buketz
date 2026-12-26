import type { NextRequest } from "next/server";
import { getSessionActor } from "@/lib/auth/access";
import { getBase } from "@/lib/bases";
import { answerRequest } from "../data";
import { readRequest, TOO_SLOW } from "../request";

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * What the open page of a table loads by itself while somebody scrolls or others change something.
 * Not a Server Action, because those run one after the other and cannot be aborted.
 */
export async function GET(
  request: NextRequest,
  {
    params,
  }: { params: Promise<{ id: string; baseId: string; tableId: string }> },
): Promise<Response> {
  const { id, baseId, tableId } = await params;
  const actor = await getSessionActor(request.headers);
  if (!actor) return answer({ error: "unauthorized" }, 401);
  // The same without access and when the base belongs to another workspace than the address says.
  const base = await getBase(actor, baseId);
  if (base?.workspaceId !== id) return answer({ error: "not_found" }, 404);
  const { searchParams } = request.nextUrl;
  const asked = readRequest(searchParams);
  if (!asked) return answer({ error: "invalid_request" }, 400);
  const found = await answerRequest(
    actor,
    baseId,
    tableId,
    searchParams,
    asked,
  );
  if (found === "too_slow") return answer({ error: TOO_SLOW }, 422);
  return found ? answer(found) : answer({ error: "not_found" }, 404);
}
