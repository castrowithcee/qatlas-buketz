import {
  GRANTED_APP_FIELDS,
  grantedAppCursorSchema,
  grantedAppListQuerySchema,
} from "@/lib/api/endpoints/app-access";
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
import { listGrantedApps } from "@/lib/apps";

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
      grantedAppListQuerySchema,
      new URL(request.url),
    );
    const list = await listGrantedApps(auth.actor, workspaceId, {
      limit,
      after: cursor ? decodeCursor(cursor, grantedAppCursorSchema) : null,
    });
    if (!list) throw errors.notFound();
    const selected = selectFields(fields, GRANTED_APP_FIELDS);
    return listResponse(
      request,
      list.items.map((app) => project(app, selected)),
      list.next && encodeCursor(list.next),
    );
  },
);
