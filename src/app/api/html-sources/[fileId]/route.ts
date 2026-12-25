import { getSessionActor } from "@/lib/auth/access";
import { getTextPreview, noteFileOpened } from "@/lib/files";

export const dynamic = "force-dynamic";

const json = (body: object, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });

/** The text of a file for a page of the app that did not load it with the rest. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ fileId: string }> },
): Promise<Response> {
  const actor = await getSessionActor(request.headers);
  if (!actor) return json({ error: "unauthorized" }, 401);
  const { fileId } = await params;
  const source = await getTextPreview(actor, fileId);
  if (!source) return json({ error: "not_found" }, 404);
  noteFileOpened(fileId);
  return json(source);
}
