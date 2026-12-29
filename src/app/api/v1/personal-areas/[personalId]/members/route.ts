import {
  PERSONAL_MEMBER_CORE_FIELDS,
  personalMemberListQuerySchema,
  personalParamsSchema,
} from "@/lib/api/endpoints/persoenlich";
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
import { memberAnswer } from "@/app/api/v1/personal-areas/answer";
import { addPersonalMember, listPersonalMembersPage } from "@/lib/personal";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { personalId } = parseInput(
      personalParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(
      personalMemberListQuerySchema,
      new URL(request.url),
    );
    const fields = selectFields(query.fields, PERSONAL_MEMBER_CORE_FIELDS);
    const page = await listPersonalMembersPage(auth.actor, personalId, {
      limit: query.limit,
      search: query.q,
      after: query.cursor ? decodeCursor(query.cursor, nameCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map(({ userId, roleName, ...rest }) =>
        project({ id: userId, ...rest, role: roleName }, fields),
      ),
      page.next ? encodeCursor(page.next) : null,
      { roles: page.roles.map(({ id, name }) => ({ id, name })) },
    );
  },
);

export const POST = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { personalId } = parseInput(
      personalParamsSchema,
      params,
      "parameter",
    );
    const { accountId, roleId } = await parseBody(
      teamspaceMemberCreationSchema,
      request,
    );
    const { status } = await addPersonalMember(auth.actor, personalId, {
      userId: accountId,
      roleId,
    });
    return memberAnswer(auth.actor, personalId, status);
  },
);
