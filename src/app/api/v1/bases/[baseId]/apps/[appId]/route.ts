import { throwBaseAppRefusal } from "@/app/api/v1/bases/[baseId]/apps/answer";
import {
  baseAppChangeSchema,
  baseAppParamsSchema,
} from "@/lib/api/endpoints/apps";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeBaseApp, deleteBaseApp, getBaseApp } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, appId } = parseInput(
    baseAppParamsSchema,
    params,
    "parameter",
  );
  const app = await getBaseApp(auth.actor, baseId, appId);
  if (!app) throw errors.notFound();
  return Response.json(app);
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, appId } = parseInput(
      baseAppParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      baseAppChangeSchema,
      request,
    );
    const result = await changeBaseApp(auth.actor, baseId, appId, {
      ...change,
      version: requestedVersion(request, version),
    });
    if (result.status !== "changed") return throwBaseAppRefusal(result);
    return Response.json(result.app);
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, appId } = parseInput(
      baseAppParamsSchema,
      params,
      "parameter",
    );
    const result = await deleteBaseApp(
      auth.actor,
      baseId,
      appId,
      requestedVersion(request),
    );
    if (result.status !== "deleted") return throwBaseAppRefusal(result);
    return Response.json(result.app);
  },
);
