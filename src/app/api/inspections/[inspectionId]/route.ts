import { getSessionActor } from "@/lib/auth/access";
import { listInspections } from "@/lib/inspection";

export const dynamic = "force-dynamic";

const answer = (body: object, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

/**
 * Whether an inspection of the account is still open, for the pages that show what it opens. Reads
 * no object, so nothing is noted. The same answer for one that is over, of others and made up.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ inspectionId: string }> },
): Promise<Response> {
  const actor = await getSessionActor(request.headers);
  if (!actor) return answer({ error: "unauthorized" }, 401);
  const { inspectionId } = await params;
  const workspaceId = new URL(request.url).searchParams.get("workspace") ?? "";
  const all = await listInspections(actor, workspaceId);
  return answer({
    open: all.some(
      ({ id, own, state }) => id === inspectionId && own && state === "open",
    ),
  });
}
