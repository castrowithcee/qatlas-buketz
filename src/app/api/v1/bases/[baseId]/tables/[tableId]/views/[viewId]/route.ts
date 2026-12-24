import {
  baseViewChangeSchema,
  baseViewParamsSchema,
} from "@/lib/api/endpoints/base-views";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { baseViewRefusal } from "@/app/api/v1/bases/answer";
import { changeBaseView, removeBaseView, resolveBaseView } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, tableId, viewId } = parseInput(
    baseViewParamsSchema,
    params,
    "parameter",
  );
  const found = await resolveBaseView(auth.actor, baseId, tableId, viewId);
  if (!found) throw errors.notFound();
  const { view, ...resolved } = found;
  return Response.json({ ...view, resolved });
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, viewId } = parseInput(
      baseViewParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      baseViewChangeSchema,
      request,
    );
    const result = await changeBaseView(auth.actor, baseId, tableId, viewId, {
      ...change,
      version: requestedVersion(request, version),
    });
    if (result.status !== "changed") throw baseViewRefusal(result);
    return Response.json(result.view);
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, viewId } = parseInput(
      baseViewParamsSchema,
      params,
      "parameter",
    );
    const result = await removeBaseView(
      auth.actor,
      baseId,
      tableId,
      viewId,
      requestedVersion(request),
    );
    if (result.status !== "removed") throw baseViewRefusal(result);
    return new Response(null, { status: 204 });
  },
);
