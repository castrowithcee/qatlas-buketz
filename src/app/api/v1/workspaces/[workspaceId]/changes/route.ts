import {
  CHANGE_FIELDS,
  changeCursorSchema,
  changeListQuerySchema,
} from "@/lib/api/endpoints/sync";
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
import { listChanges } from "@/lib/sync";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(changeListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, CHANGE_FIELDS);
    const after =
      query.after === undefined
        ? null
        : decodeCursor(query.after, changeCursorSchema, "after");
    if (after && after.workspaceId !== workspaceId.toLowerCase()) {
      throw errors.invalidRequest(
        "The cursor belongs to another workspace.",
        "after",
        "Use the cursor of this workspace or call without 'after'.",
      );
    }
    const result = await listChanges(auth.actor, workspaceId, {
      after: after?.seq ?? null,
      limit: query.limit,
    });
    if (result.status !== "ok") {
      throw result.status === "expired"
        ? errors.cursorExpired()
        : errors.notFound();
    }
    return listResponse(
      request,
      result.items.map((change) => project(change, fields)),
      encodeCursor({ workspaceId: workspaceId.toLowerCase(), seq: result.seq }),
      { hasMore: result.hasMore },
    );
  },
);
