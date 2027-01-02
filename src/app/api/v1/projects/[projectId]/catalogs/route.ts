import { projectListsSchema } from "@/lib/api/endpoints/kataloge";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getProjectCatalogs, setProjectLists } from "@/lib/catalogs/lists";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { projectId } = parseInput(projectParamsSchema, params, "parameter");
  const catalogs = await getProjectCatalogs(auth.actor, projectId);
  if (!catalogs) throw errors.notFound();
  return Response.json(catalogs);
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { version, statusListId, typeListId } = await parseBody(
      projectListsSchema,
      request,
    );
    const result = await setProjectLists(auth.actor, projectId, {
      version: requestedVersion(request, version),
      statuses: statusListId,
      "task-types": typeListId,
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.catalogs);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not manage the project.");
      case "invalid_list": {
        const field =
          result.catalog === "statuses" ? "statusListId" : "typeListId";
        throw errors.invalidRequest(
          `'${field}' must name a list of the workspace, or one that the project has for itself.`,
          field,
        );
      }
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
