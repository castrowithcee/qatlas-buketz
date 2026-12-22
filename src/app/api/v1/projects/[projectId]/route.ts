import {
  projectChangeSchema,
  projectParamsSchema,
} from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeProject } from "@/lib/projects";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { version, ...change } = await parseBody(
      projectChangeSchema,
      request,
    );
    const result = await changeProject(auth.actor, projectId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden(
          "The account may not make this change to the project.",
        );
      case "invalid_name":
        throw errors.invalidRequest(
          "The name is empty or longer than 100 characters.",
          "name",
        );
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
    const { id, name, archived, customFields, sharing, roleName } =
      result.project;
    return Response.json({
      id,
      name,
      archived,
      version: result.project.version,
      customFields,
      sharing,
      role: roleName,
    });
  },
);
