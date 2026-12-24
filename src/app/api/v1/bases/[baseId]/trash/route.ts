import {
  BASE_TRASH_FIELDS,
  baseTrashCursorSchema,
  baseTrashListQuerySchema,
} from "@/lib/api/endpoints/base-trash";
import { baseParamsSchema } from "@/lib/api/endpoints/bases";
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
import { throwBaseTrashRefusal } from "@/app/api/v1/bases/trash";
import { listBaseTrash } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const { limit, cursor, fields, kind } = parseQuery(
      baseTrashListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseTrash(auth.actor, baseId, {
      kinds: kind && [kind],
      limit,
      after: cursor ? decodeCursor(cursor, baseTrashCursorSchema) : null,
    });
    if (page.status !== "ok") return throwBaseTrashRefusal(page, "edit");
    const selected = selectFields(fields, BASE_TRASH_FIELDS);
    return listResponse(
      request,
      page.items.map((item) => project(item, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);
