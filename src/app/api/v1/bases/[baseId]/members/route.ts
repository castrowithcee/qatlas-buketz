import {
  BASE_MEMBER_CORE_FIELDS,
  baseMemberListQuerySchema,
  baseParamsSchema,
} from "@/lib/api/endpoints/bases";
import {
  nameCursorSchema,
  teamspaceMemberCreationSchema,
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
import { memberAnswer } from "@/app/api/v1/bases/answer";
import { addBaseMember, listBaseMembersPage } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const query = parseQuery(baseMemberListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, BASE_MEMBER_CORE_FIELDS);
    const page = await listBaseMembersPage(auth.actor, baseId, {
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
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const { accountId, roleId } = await parseBody(
      teamspaceMemberCreationSchema,
      request,
    );
    const { status } = await addBaseMember(auth.actor, baseId, {
      userId: accountId,
      roleId,
    });
    return memberAnswer(auth.actor, baseId, status);
  },
);
