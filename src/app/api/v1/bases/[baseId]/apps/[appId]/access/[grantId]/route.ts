import {
  grantAnswer,
  throwAccessRefusal,
} from "@/app/api/v1/bases/[baseId]/apps/[appId]/access/answer";
import {
  appGrantChangeSchema,
  appGrantParamsSchema,
} from "@/lib/api/endpoints/app-access";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeAppAccess, endAppAccess } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId, appId, grantId } = parseInput(
      appGrantParamsSchema,
      params,
      "parameter",
    );
    const { version, level } = await parseBody(appGrantChangeSchema, request);
    const result = await changeAppAccess(auth.actor, baseId, appId, grantId, {
      version: requestedVersion(request, version),
      level,
    });
    if (result.status !== "changed") return throwAccessRefusal(result);
    return Response.json(grantAnswer(result.grant));
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId, appId, grantId } = parseInput(
      appGrantParamsSchema,
      params,
      "parameter",
    );
    const result = await endAppAccess(
      auth.actor,
      baseId,
      appId,
      grantId,
      requestedVersion(request),
    );
    if (result.status !== "ended") return throwAccessRefusal(result);
    return new Response(null, { status: 204 });
  },
);
