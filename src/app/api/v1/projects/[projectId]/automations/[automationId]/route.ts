import {
  automationChangeSchema,
  automationParamsSchema,
} from "@/lib/api/endpoints/automatisierung";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  changeAutomation,
  getAutomation,
  removeAutomation,
} from "@/lib/automations";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { projectId, automationId } = parseInput(
    automationParamsSchema,
    params,
    "parameter",
  );
  const result = await getAutomation(auth.actor, projectId, automationId);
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
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId, automationId } = parseInput(
      automationParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      automationChangeSchema,
      request,
    );
    const result = await changeAutomation(auth.actor, projectId, automationId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.automation);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "read_only":
        throw errors.conflict(
          "This is a workflow that is more than a rule, or has changes that are not published. Its trigger and action cannot be changed here.",
          undefined,
          "Only switch it with active, or delete it.",
        );
      case "unpublished":
        throw errors.conflict(
          "The workflow is not published yet, so there is nothing to switch on.",
          "active",
          "Publish it first.",
        );
    }
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId, automationId } = parseInput(
      automationParamsSchema,
      params,
      "parameter",
    );
    const result = await removeAutomation(
      auth.actor,
      projectId,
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
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
