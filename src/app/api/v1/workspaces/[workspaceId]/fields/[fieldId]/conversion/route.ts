import { throwConversionRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import {
  conversionQuerySchema,
  conversionSchema,
  fieldCursorSchema,
  fieldParamsSchema,
  LOST_VALUE_FIELDS,
  type ConversionNotice,
} from "@/lib/api/endpoints/felder";
import { ApiError } from "@/lib/api/errors";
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
import { convertField, previewConversion } from "@/lib/fields";

export const dynamic = "force-dynamic";

const NOTICES: Record<ConversionNotice, string> = {
  projects_without_history:
    "Values at projects have no history. Only this preview names their former value, and of hidden projects nothing does.",
  trashed_options_become_visible:
    "Some new options are named after values that only tasks in the trash have. Whoever sees the field will see these names.",
};

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, fieldId } = parseInput(
      fieldParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(conversionQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, LOST_VALUE_FIELDS);
    const result = await previewConversion(auth.actor, workspaceId, fieldId, {
      type: query.type,
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, fieldCursorSchema)
        : null,
    });
    if (result.status !== "ok") return throwConversionRefusal(result);
    const { withoutHistory, ...preview } = result.preview;
    const notices: ConversionNotice[] = [];
    if (withoutHistory) notices.push("projects_without_history");
    if (preview.newOptions.unnamed > 0) {
      notices.push("trashed_options_become_visible");
    }
    return listResponse(
      request,
      result.items.map((item) => project(item, fields)),
      result.next ? encodeCursor(result.next) : null,
      {
        ...preview,
        notices: notices.map((code) => ({ code, message: NOTICES[code] })),
      },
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
    const body = await parseBody(conversionSchema, request);
    const result = await convertField(auth.actor, workspaceId, fieldId, body);
    switch (result.status) {
      case "converted": {
        const { field, converted, emptied } = result;
        return Response.json({ field, converted, emptied });
      }
      case "outdated":
        throw new ApiError({
          status: 409,
          code: "conversion_outdated",
          message:
            "Nothing was changed. Something about the field or its values changed since the preview.",
          field: "state",
          next: "Read the preview again, check it and send its state with a new Idempotency-Key.",
        });
      case "unconfirmed":
        throw new ApiError({
          status: 409,
          code: "conversion_unconfirmed",
          message:
            "Nothing was changed. Values cannot be converted and would be emptied, and 'emptied' does not name their number.",
          field: "emptied",
          next: "Check the preview and send its values.notConvertible as 'emptied' with a new Idempotency-Key.",
        });
      default:
        return throwConversionRefusal(result);
    }
  },
);
