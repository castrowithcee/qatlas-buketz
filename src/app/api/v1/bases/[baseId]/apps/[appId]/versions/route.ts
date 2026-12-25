import { throwUnread } from "@/app/api/v1/bases/[baseId]/apps/answer";
import {
  BASE_APP_VERSION_FIELDS,
  baseAppParamsSchema,
  baseAppVersionCursorSchema,
  baseAppVersionListQuerySchema,
} from "@/lib/api/endpoints/apps";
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
import { listBaseAppVersions } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, appId } = parseInput(
      baseAppParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      baseAppVersionListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseAppVersions(auth.actor, baseId, appId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, baseAppVersionCursorSchema).number
        : null,
    });
    if (page.status !== "ok") return throwUnread(page.status);
    const selected = selectFields(fields, BASE_APP_VERSION_FIELDS);
    return listResponse(
      request,
      page.items.map((version) => project(version, selected)),
      page.next === null ? null : encodeCursor({ number: page.next }),
    );
  },
);
