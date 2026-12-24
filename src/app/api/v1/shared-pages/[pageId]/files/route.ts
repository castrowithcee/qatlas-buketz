import {
  SHARED_FILE_FIELDS,
  sharedFileCursorSchema,
  sharedFileListQuerySchema,
} from "@/lib/api/endpoints/geteilte-seiten";
import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listSharedFiles } from "@/lib/shares";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      sharedFileListQuerySchema,
      new URL(request.url),
    );
    const list = await listSharedFiles(auth.actor, pageId, {
      limit,
      after: cursor ? decodeCursor(cursor, sharedFileCursorSchema) : null,
    });
    if (!list) throw errors.notFound();
    const selected = selectFields(fields, SHARED_FILE_FIELDS);
    return listResponse(
      request,
      list.items.map((file) => project(file, selected)),
      list.next && encodeCursor(list.next),
    );
  },
);
