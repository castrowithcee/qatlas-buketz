import { getSessionActor } from "@/lib/auth/access";
import { hasInstanceTrouble } from "@/lib/instance-overview";

export const dynamic = "force-dynamic";

/** For the frame, after the page is shown. For whoever may not see the overview it does not exist. */
export async function GET(request: Request): Promise<Response> {
  const headers = { "Cache-Control": "private, no-store" };
  const actor = await getSessionActor(request.headers);
  const trouble = actor && (await hasInstanceTrouble(actor));
  return trouble === null
    ? Response.json({ error: "not_found" }, { status: 404, headers })
    : Response.json({ trouble }, { headers });
}
