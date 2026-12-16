import {
  FIELD_CORE_FIELDS,
  fieldCreationSchema,
  fieldCursorSchema,
  fieldListQuerySchema,
} from "@/lib/api/endpoints/felder";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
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
import { createField, listFieldsPage } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(fieldListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, FIELD_CORE_FIELDS);
    const page = await listFieldsPage(auth.actor, workspaceId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, fieldCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((item) => project(item, fields)),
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
    const body = await parseBody(fieldCreationSchema, request);
    const result = await createField(auth.actor, workspaceId, body);
    if (result.status === "created") {
      return Response.json(result.field, { status: 201 });
    }
    if (result.status === "invalid_project") {
      throw errors.invalidRequest(
        "There is no such project in this workspace, or it is hidden from this account.",
        "projectId",
      );
    }
    return throwFieldRefusal(result.status);
  },
);
