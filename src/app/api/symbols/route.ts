import { getSessionActor } from "@/lib/auth/access";
import { listPlaceSymbols } from "@/lib/symbols";

export const dynamic = "force-dynamic";

/** The symbols of all places as the layout of the app reads them, for when others change one. */
export async function GET(request: Request): Promise<Response> {
  const headers = { "Cache-Control": "private, no-store" };
  const actor = await getSessionActor(request.headers);
  return actor
    ? Response.json(await listPlaceSymbols(actor), { headers })
    : Response.json({ error: "unauthorized" }, { status: 401, headers });
}
