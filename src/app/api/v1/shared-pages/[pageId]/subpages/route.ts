import {
  SHARED_SUBPAGE_FIELDS,
  sharedSubpageCursorSchema,
  sharedSubpageListQuerySchema,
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
import { listSharedSubpages } from "@/lib/shares";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      sharedSubpageListQuerySchema,
      new URL(request.url),
    );
    const list = await listSharedSubpages(auth.actor, pageId, {
      limit,
      after: cursor ? decodeCursor(cursor, sharedSubpageCursorSchema).id : null,
    });
    if (!list) throw errors.notFound();
    const selected = selectFields(fields, SHARED_SUBPAGE_FIELDS);
    return listResponse(
      request,
      list.items.map((page) => project(page, selected)),
      list.next && encodeCursor({ id: list.next }),
    );
  },
);
