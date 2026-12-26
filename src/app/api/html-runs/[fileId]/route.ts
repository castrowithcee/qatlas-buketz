import { getSessionActor } from "@/lib/auth/access";
import { startHtmlRun } from "@/lib/files";

export const dynamic = "force-dynamic";

const json = (body: object, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

/** The address under which an HTML file runs with its scripts, for a page of the app that asks on a click. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ fileId: string }> },
): Promise<Response> {
  if (request.headers.get("sec-fetch-site") !== "same-origin") {
    return json({ error: "forbidden" }, 403);
  }
  const actor = await getSessionActor(request.headers);
  if (!actor) return json({ error: "unauthorized" }, 401);
  const url = await startHtmlRun(actor, (await params).fileId);
  return url ? json({ url }) : json({ error: "not_found" }, 404);
}
