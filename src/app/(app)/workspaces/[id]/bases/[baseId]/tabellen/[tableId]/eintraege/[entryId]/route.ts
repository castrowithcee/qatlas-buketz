import type { NextRequest } from "next/server";
import { commentPage } from "@/app/_ui/comments/comment-data";
import { getSessionActor } from "@/lib/auth/access";
import { COMMENT_PARAM } from "@/lib/auth/routes";
import { getBase, listEntryFiles } from "@/lib/bases";
import { MAX_ENTRY_FILES } from "@/lib/fields/value";
import { entryComments } from "../../../../../entry-comments";
import type { EntryParts } from "../../use-entry-parts";

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** The files and comments of an open entry. Not a Server Action, for the same reasons as its table. */
export async function GET(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{
      id: string;
      baseId: string;
      tableId: string;
      entryId: string;
    }>;
  },
): Promise<Response> {
  const { id, ...ref } = await params;
  const actor = await getSessionActor(request.headers);
  if (!actor) return answer({ error: "unauthorized" }, 401);
  // The same without access and when the base belongs to another workspace than the address says.
  const base = await getBase(actor, ref.baseId);
  if (base?.workspaceId !== id) return answer({ error: "not_found" }, 404);
  const [files, comments] = await Promise.all([
    listEntryFiles(actor, ref, { limit: MAX_ENTRY_FILES, after: null }),
    commentPage(
      entryComments(actor, id, ref),
      { after: null },
      request.nextUrl.searchParams.get(COMMENT_PARAM),
    ),
  ]);
  if (!files || !comments) return answer({ error: "not_found" }, 404);
  return answer({
    files: {
      files: files.items,
      hidden: files.hidden,
      unavailable: files.unavailable,
    },
    comments: { items: comments.items, next: comments.next },
  } satisfies EntryParts);
}
