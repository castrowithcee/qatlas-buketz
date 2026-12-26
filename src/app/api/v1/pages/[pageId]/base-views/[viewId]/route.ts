import {
  basePageViewChangeSchema,
  basePageViewParamsSchema,
} from "@/lib/api/endpoints/base-views";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { basePageViewRefusal } from "@/app/api/v1/bases/answer";
import { changeBasePageView, resolveBasePageView } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { pageId, viewId } = parseInput(
    basePageViewParamsSchema,
    params,
    "parameter",
  );
  const found = await resolveBasePageView(auth.actor, pageId, viewId);
  if (!found) throw errors.notFound();
  const { view, ...resolved } = found;
  return Response.json({ ...view, resolved });
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId, viewId } = parseInput(
      basePageViewParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      basePageViewChangeSchema,
      request,
    );
    const result = await changeBasePageView(auth.actor, pageId, viewId, {
      ...change,
      version: requestedVersion(request, version),
    });
    if (!("view" in result)) throw basePageViewRefusal(result);
    return Response.json(result.view, {
      status: result.status === "created" ? 201 : 200,
    });
  },
);
