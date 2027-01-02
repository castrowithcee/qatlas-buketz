import {
  PROJECT_FIELD_CORE_FIELDS,
  projectFieldCreationSchema,
  projectFieldListQuerySchema,
} from "@/lib/api/endpoints/felder";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  positionCursorSchema,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { bindField, listProjectFieldsPage } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const query = parseQuery(projectFieldListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, PROJECT_FIELD_CORE_FIELDS);
    const page = await listProjectFieldsPage(auth.actor, projectId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, positionCursorSchema)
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
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const body = await parseBody(projectFieldCreationSchema, request);
    const result = await bindField(auth.actor, projectId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.projectField, { status: 201 });
      case "invalid_field":
        throw errors.invalidRequest(
          "This project cannot use such a field.",
          "fieldId",
        );
      case "invalid_default":
        throw errors.invalidRequest(result.message, "defaultValue");
      case "archived":
        throw errors.conflict(
          "The field is archived.",
          "fieldId",
          "Bring the field back with archived: false or choose another one.",
        );
      case "invalid_after":
        return throwFieldRefusal(result.status);
      case "already_bound":
        throw errors.conflict(
          "The project already uses this field for this target.",
          "fieldId",
          "Read the fields of the project and change the existing entry.",
        );
      default:
        return throwFieldRefusal(result.status);
    }
  },
);
