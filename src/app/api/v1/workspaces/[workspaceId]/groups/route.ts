import {
  GROUP_CORE_FIELDS,
  groupCreationSchema,
  groupCursorSchema,
  groupListQuerySchema,
  workspaceParamsSchema,
} from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  throwGroupRefusal,
  toAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/groups/answer";
import { createGroup, listGroups } from "@/lib/groups";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(groupListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, GROUP_CORE_FIELDS);
    const page = await listGroups(auth.actor, workspaceId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, groupCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((group) => project(toAnswer(group), fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(groupCreationSchema, request);
    const result = await createGroup(auth.actor, workspaceId, body);
    if (result.status !== "created") return throwGroupRefusal(result);
    return Response.json(toAnswer(result.group), { status: 201 });
  },
);
