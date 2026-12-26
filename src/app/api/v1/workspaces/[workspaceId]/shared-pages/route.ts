import {
  SHARED_PAGE_FIELDS,
  sharedPageCursorSchema,
  sharedPageListQuerySchema,
} from "@/lib/api/endpoints/geteilte-seiten";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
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
import { listSharedWithMe } from "@/lib/shares";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      sharedPageListQuerySchema,
      new URL(request.url),
    );
    const list = await listSharedWithMe(auth.actor, workspaceId, {
      limit,
      after: cursor ? decodeCursor(cursor, sharedPageCursorSchema) : null,
    });
    if (!list) throw errors.notFound();
    const selected = selectFields(fields, SHARED_PAGE_FIELDS);
    return listResponse(
      request,
      list.items.map((page) => project(page, selected)),
      list.next && encodeCursor(list.next),
    );
  },
);
