import {
  FIELD_TRASH_FIELDS,
  fieldTrashCursorSchema,
  fieldTrashListQuerySchema,
} from "@/lib/api/endpoints/felder";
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
import { listFieldTrash } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields, projectId } = parseQuery(
      fieldTrashListQuerySchema,
      new URL(request.url),
    );
    const page = await listFieldTrash(auth.actor, workspaceId, {
      projectId,
      limit,
      after: cursor ? decodeCursor(cursor, fieldTrashCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    const selected = selectFields(fields, FIELD_TRASH_FIELDS);
    return listResponse(
      request,
      page.items.map((item) => project(item, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);
