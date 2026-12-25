import type { NextRequest } from "next/server";
import { resolveShownForm } from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import { answer } from "../answer";
import { FORM_PARAM, PAGE_PARAM, type EmbeddedForm } from "../request";

/** What the block of a form on a page shows, see ../route.ts. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; baseId: string }> },
): Promise<Response> {
  const { id, baseId } = await params;
  const actor = await getSessionActor(request.headers);
  if (!actor) return answer({ error: "unauthorized" }, 401);
  const { searchParams } = request.nextUrl;
  const found = await resolveShownForm(
    actor,
    searchParams.get(PAGE_PARAM) ?? "",
    { baseId, formId: searchParams.get(FORM_PARAM) ?? "" },
  );
  if (found?.base.workspaceId !== id)
    return answer({ error: "not_found" }, 404);
  const shown: EmbeddedForm = {
    ...found,
    // Only whoever can mend the form has to know what it lacks.
    gaps: found.canChange ? found.gaps : [],
    accountId: actor.accountId,
  };
  return answer(shown);
}
