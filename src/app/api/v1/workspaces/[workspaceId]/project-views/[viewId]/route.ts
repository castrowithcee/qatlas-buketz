import {
  projectViewChangeSchema,
  taskViewParamsSchema,
} from "@/lib/api/endpoints/ansichten";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  changeProjectView,
  removeProjectView,
  resolveProjectView,
} from "@/lib/views/projects";

export const dynamic = "force-dynamic";

const forbidden = () =>
  errors.forbidden("The account may not change or share this view.");

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId, viewId } = parseInput(
    taskViewParamsSchema,
    params,
    "parameter",
  );
  const found = await resolveProjectView(auth.actor, workspaceId, viewId);
  if (!found) throw errors.notFound();
  const { view, options, query, ignored } = found;
  return Response.json({ ...view, resolved: { options, query, ignored } });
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
      projectViewChangeSchema,
      request,
    );
    const result = await changeProjectView(auth.actor, workspaceId, viewId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.view);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw forbidden();
      case "author_gone":
        throw errors.conflict(
          "The author of the view no longer exists, so it cannot become personal again.",
          "shared",
          "Keep the view shared or delete it.",
        );
      case "invalid_name":
        throw errors.invalidRequest("The name is empty or too long.", "name");
      case "invalid_options":
        throw errors.invalidRequest(
          `The workspace does not offer: ${result.ignored.map(({ key }) => key).join(", ")}.`,
          "options",
        );
      case "invalid_after":
        throw errors.invalidRequest(
          "Not another view of this workspace.",
          "after",
        );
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
    const result = await removeProjectView(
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
      case "forbidden":
        throw forbidden();
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
