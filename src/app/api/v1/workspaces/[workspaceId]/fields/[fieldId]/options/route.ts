import {
  fieldParamsSchema,
  OPTION_CORE_FIELDS,
  optionCreationSchema,
  optionListQuerySchema,
} from "@/lib/api/endpoints/felder";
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
import { createOption, listOptionsPage } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, fieldId } = parseInput(
      fieldParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(optionListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, OPTION_CORE_FIELDS);
    const page = await listOptionsPage(auth.actor, workspaceId, fieldId, {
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
    const { workspaceId, fieldId } = parseInput(
      fieldParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(optionCreationSchema, request);
    const result = await createOption(auth.actor, workspaceId, fieldId, body);
    if (result.status === "created") {
      return Response.json(result.option, { status: 201 });
    }
    if (result.status === "no_options") {
      throw errors.conflict(
        "The type of this field has no options.",
        undefined,
        "Use a field of the type single_select or multi_select.",
      );
    }
    return throwFieldRefusal(result.status);
  },
);
