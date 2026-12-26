import {
  baseFieldChangeSchema,
  baseFieldParamsSchema,
} from "@/lib/api/endpoints/base-fields";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBaseFieldRefusal } from "@/app/api/v1/bases/answer";
import { throwBaseTrashRefusal } from "@/app/api/v1/bases/trash";
import { changeBaseField, getBaseField, deleteBaseField } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, tableId, fieldId } = parseInput(
    baseFieldParamsSchema,
    params,
    "parameter",
  );
  const field = await getBaseField(auth.actor, baseId, tableId, fieldId);
  if (!field) throw errors.notFound();
  return Response.json(field);
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, fieldId } = parseInput(
      baseFieldParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      baseFieldChangeSchema,
      request,
    );
    const result = await changeBaseField(auth.actor, baseId, tableId, fieldId, {
      ...change,
      version: requestedVersion(request, version),
    });
    if (result.status !== "changed") return throwBaseFieldRefusal(result);
    return Response.json(result.field);
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, fieldId } = parseInput(
      baseFieldParamsSchema,
      params,
      "parameter",
    );
    const result = await deleteBaseField(
      auth.actor,
      baseId,
      tableId,
      fieldId,
      requestedVersion(request),
    );
    if (result.status !== "deleted")
      return throwBaseTrashRefusal(result, "manage");
    return Response.json(result.field);
  },
);
