import {
  TEAMSPACE_CORE_FIELDS,
  nameCursorSchema,
  teamspaceCreationSchema,
  teamspaceListQuerySchema,
} from "@/lib/api/endpoints/projektwissen";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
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
import { refuseTokenForGroup } from "@/app/api/v1/responsible-group";
import {
  throwTeamspaceRefusal,
  toAnswer,
} from "@/app/api/v1/teamspaces/answer";
import { createTeamspace, listTeamspacesPage } from "@/lib/teamspaces";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(teamspaceListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, TEAMSPACE_CORE_FIELDS);
    const page = await listTeamspacesPage(auth.actor, workspaceId, {
      archived: query.archived ?? false,
      limit: query.limit,
      after: query.cursor ? decodeCursor(query.cursor, nameCursorSchema) : null,
      responsibleGroupId: query.responsibleGroupId,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((teamspace) => project(toAnswer(teamspace), fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(teamspaceCreationSchema, request);
    refuseTokenForGroup(auth.actor, body.responsibleGroup);
    const result = await createTeamspace(auth.actor, workspaceId, body);
    if (result.status !== "created") {
      return throwTeamspaceRefusal(
        result,
        "The account may not create teamspaces in this workspace.",
        "responsibleGroup",
      );
    }
    return Response.json(toAnswer(result.teamspace), { status: 201 });
  },
);
