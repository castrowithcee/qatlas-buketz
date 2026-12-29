import {
  TEAMSPACE_MEMBER_CORE_FIELDS,
  nameCursorSchema,
  teamspaceMemberCreationSchema,
  teamspaceMemberListQuerySchema,
  teamspaceParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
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
import { memberAnswer } from "@/app/api/v1/teamspaces/answer";
import { addTeamspaceMember, listTeamspaceMembersPage } from "@/lib/teamspaces";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { teamspaceId } = parseInput(
      teamspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(
      teamspaceMemberListQuerySchema,
      new URL(request.url),
    );
    const fields = selectFields(query.fields, TEAMSPACE_MEMBER_CORE_FIELDS);
    const page = await listTeamspaceMembersPage(auth.actor, teamspaceId, {
      limit: query.limit,
      search: query.q,
      after: query.cursor ? decodeCursor(query.cursor, nameCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map(({ userId, roleName, groups, ...rest }) =>
        project(
          {
            id: userId,
            ...rest,
            role: roleName,
            groups: groups.map(({ roleName, ...group }) => ({
              ...group,
              role: roleName,
            })),
          },
          fields,
        ),
      ),
      page.next ? encodeCursor(page.next) : null,
      { roles: page.roles.map(({ id, name }) => ({ id, name })) },
    );
  },
);

export const POST = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { teamspaceId } = parseInput(
      teamspaceParamsSchema,
      params,
      "parameter",
    );
    const { accountId, roleId } = await parseBody(
      teamspaceMemberCreationSchema,
      request,
    );
    const { status } = await addTeamspaceMember(auth.actor, teamspaceId, {
      userId: accountId,
      roleId,
    });
    return memberAnswer(auth.actor, teamspaceId, status);
  },
);
