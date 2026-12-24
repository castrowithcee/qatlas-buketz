import {
  BASE_CORE_FIELDS,
  baseCreationSchema,
  baseListQuerySchema,
} from "@/lib/api/endpoints/bases";
import { nameCursorSchema } from "@/lib/api/endpoints/projektwissen";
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
import { throwBaseRefusal, toAnswer } from "@/app/api/v1/bases/answer";
import { refuseTokenForGroup } from "@/app/api/v1/responsible-group";
import { createBase, createOwnBase, listBasesPage } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(baseListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, BASE_CORE_FIELDS);
    const page = await listBasesPage(auth.actor, workspaceId, {
      archived: query.archived ?? false,
      limit: query.limit,
      after: query.cursor ? decodeCursor(query.cursor, nameCursorSchema) : null,
      groupId: query.groupId,
      personalAreaId: query.personalAreaId,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((base) => project(toAnswer(base), fields)),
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
    const { personal, ...body } = await parseBody(baseCreationSchema, request);
    refuseTokenForGroup(auth.actor, body.responsibleGroup);
    const result = personal
      ? await createOwnBase(auth.actor, workspaceId, body)
      : await createBase(auth.actor, workspaceId, body);
    if (result.status !== "created") {
      return throwBaseRefusal(
        result,
        personal
          ? "The account may not have a personal area in this workspace, or the token leaves it out."
          : "The account may not create bases in this workspace.",
        "responsibleGroup",
      );
    }
    return Response.json(toAnswer(result.base), { status: 201 });
  },
);
