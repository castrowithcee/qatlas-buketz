import {
  baseAutomationChangeSchema,
  baseAutomationParamsSchema,
} from "@/lib/api/endpoints/base-automations";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  changeBaseAutomation,
  getBaseAutomation,
  removeBaseAutomation,
} from "@/lib/automations";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, automationId } = parseInput(
    baseAutomationParamsSchema,
    params,
    "parameter",
  );
  const result = await getBaseAutomation(auth.actor, baseId, automationId);
  switch (result.status) {
    case "ok":
      return Response.json(result.automation);
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden();
  }
});

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId, automationId } = parseInput(
      baseAutomationParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      baseAutomationChangeSchema,
      request,
    );
    const result = await changeBaseAutomation(
      auth.actor,
      baseId,
      automationId,
      {
        ...change,
        version: requestedVersion(request, version),
      },
    );
    switch (result.status) {
      case "changed":
        return Response.json(result.automation);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
      case "locked":
      case "restricted":
        throw errors.baseProtected(result.status);
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId, automationId } = parseInput(
      baseAutomationParamsSchema,
      params,
      "parameter",
    );
    const result = await removeBaseAutomation(
      auth.actor,
      baseId,
      automationId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "removed":
        return new Response(null, { status: 204 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
      case "locked":
      case "restricted":
        throw errors.baseProtected(result.status);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
