import { fileContentResponse } from "@/app/api/v1/files/content-answer";
import { getSessionActor } from "@/lib/auth/access";
import { openInspectedFile } from "@/lib/inspection";
import { StorageNotFoundError } from "@/lib/storage";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const refused = (error: string, status: number) =>
  Response.json({ error }, { status, headers: NO_STORE });

/**
 * A file of a personal area for whoever inspects it. Only with a session, and each request is noted
 * and checked anew: the address is worth nothing without an open inspection of the same account.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ inspectionId: string; fileId: string }> },
): Promise<Response> {
  const actor = await getSessionActor(request.headers);
  if (!actor) return refused("unauthorized", 401);
  const { inspectionId, fileId } = await params;
  // The same without an open inspection, for a file of another place and when there is none.
  const file = await openInspectedFile(actor, inspectionId, fileId);
  if (!file) return refused("not_found", 404);
  const inline =
    new URL(request.url).searchParams.get("disposition") === "inline";
  try {
    const response = await fileContentResponse(
      request,
      file,
      `"${file.version}"`,
      inline,
    );
    response.headers.set("Cache-Control", NO_STORE["Cache-Control"]);
    return response;
  } catch (error) {
    if (error instanceof StorageNotFoundError) return refused("not_found", 404);
    throw error;
  }
}
