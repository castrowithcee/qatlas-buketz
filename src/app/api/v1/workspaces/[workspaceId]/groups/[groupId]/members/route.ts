import {
  GROUP_MEMBER_CORE_FIELDS,
  groupCursorSchema,
  groupMemberCreationSchema,
  groupMemberListQuerySchema,
  groupParamsSchema,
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
import { throwGroupRefusal } from "@/app/api/v1/workspaces/[workspaceId]/groups/answer";
import { addGroupMember, listGroupMembers } from "@/lib/groups";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, groupId } = parseInput(
      groupParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(groupMemberListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, GROUP_MEMBER_CORE_FIELDS);
    const page = await listGroupMembers(auth.actor, workspaceId, groupId, {
      limit: query.limit,
      search: query.q,
      after: query.cursor
        ? decodeCursor(query.cursor, groupCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map(({ userId, ...rest }) =>
        project({ id: userId, ...rest }, fields),
      ),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, groupId } = parseInput(
      groupParamsSchema,
      params,
      "parameter",
    );
    const { accountId } = await parseBody(groupMemberCreationSchema, request);
    const result = await addGroupMember(
      auth.actor,
      workspaceId,
      groupId,
      accountId,
    );
    if (result.status !== "added") return throwGroupRefusal(result);
    return new Response(null, { status: 204 });
  },
);
