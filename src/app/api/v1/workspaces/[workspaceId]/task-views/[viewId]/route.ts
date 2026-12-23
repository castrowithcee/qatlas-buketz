import {
  taskViewChangeSchema,
  taskViewParamsSchema,
} from "@/lib/api/endpoints/ansichten";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  changeTaskView,
  getTaskView,
  removeTaskView,
} from "@/lib/views/workspace";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId, viewId } = parseInput(
    taskViewParamsSchema,
    params,
    "parameter",
  );
  const view = await getTaskView(auth.actor, workspaceId, viewId);
  if (!view) throw errors.notFound();
  return Response.json(view);
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, viewId } = parseInput(
      taskViewParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      taskViewChangeSchema,
      request,
    );
    const result = await changeTaskView(auth.actor, workspaceId, viewId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.view);
      case "not_found":
        throw errors.notFound();
      case "invalid_name":
        throw errors.invalidRequest("The name is empty or too long.", "name");
      case "invalid_options":
        throw errors.invalidRequest(result.message, "options");
      case "invalid_after":
        throw errors.invalidRequest("Not another view of yours.", "after");
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, viewId } = parseInput(
      taskViewParamsSchema,
      params,
      "parameter",
    );
    const result = await removeTaskView(
      auth.actor,
      workspaceId,
      viewId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "removed":
        return new Response(null, { status: 204 });
      case "not_found":
        throw errors.notFound();
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
