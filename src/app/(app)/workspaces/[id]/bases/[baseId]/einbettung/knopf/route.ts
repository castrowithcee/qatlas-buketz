import type { NextRequest } from "next/server";
import { getSessionActor } from "@/lib/auth/access";
import { resolveShownButton } from "@/lib/bases";
import { answer } from "../answer";
import { ENTRY_PARAM, FIELD_PARAM } from "../request";

/** What the block of a button on a page shows, see ../route.ts. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; baseId: string }> },
): Promise<Response> {
  const { id, baseId } = await params;
  const actor = await getSessionActor(request.headers);
  if (!actor) return answer({ error: "unauthorized" }, 401);
  const { searchParams } = request.nextUrl;
  const found = await resolveShownButton(actor, {
    baseId,
    fieldId: searchParams.get(FIELD_PARAM) ?? "",
    entryId: searchParams.get(ENTRY_PARAM) ?? "",
  });
  return found?.base.workspaceId === id
    ? answer(found)
    : answer({ error: "not_found" }, 404);
}
