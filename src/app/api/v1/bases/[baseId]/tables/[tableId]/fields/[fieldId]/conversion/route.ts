import {
  baseConversionQuerySchema,
  baseConversionSchema,
  baseFieldParamsSchema,
} from "@/lib/api/endpoints/base-fields";
import { parseBody, parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { throwBaseConversionRefusal } from "@/app/api/v1/bases/answer";
import { convertBaseField, previewBaseConversion } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, fieldId } = parseInput(
      baseFieldParamsSchema,
      params,
      "parameter",
    );
    const { type } = parseQuery(
      baseConversionQuerySchema,
      new URL(request.url),
    );
    const result = await previewBaseConversion(
      auth.actor,
      baseId,
      tableId,
      fieldId,
      type,
    );
    if (result.status !== "ok") return throwBaseConversionRefusal(result);
    return Response.json(result.preview);
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, fieldId } = parseInput(
      baseFieldParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(baseConversionSchema, request);
    const result = await convertBaseField(
      auth.actor,
      baseId,
      tableId,
      fieldId,
      body,
    );
    if (result.status !== "started") return throwBaseConversionRefusal(result);
    return Response.json(result.field);
  },
);
