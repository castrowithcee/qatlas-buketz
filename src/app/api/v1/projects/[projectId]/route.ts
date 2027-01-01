import {
  PROJECT_FIELDS,
  projectChangeSchema,
  projectParamsSchema,
} from "@/lib/api/endpoints/zugriff";
import { projectQuerySchema } from "@/lib/api/endpoints/verweise";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery, project, selectFields } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { answerPlaceDeletion } from "@/app/api/v1/place-trash";
import {
  refuseTokenForGroup,
  throwResponsibleGroupRefusal,
} from "@/app/api/v1/responsible-group";
import { changeProject, getProject } from "@/lib/projects";
import { withLinks } from "@/app/api/v1/links";
import { toAnswer } from "@/app/api/v1/projects/answer";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { fields } = parseQuery(projectQuerySchema, new URL(request.url));
    return withLinks(
      auth.actor,
      "project",
      projectId,
      selectFields(fields, PROJECT_FIELDS),
      async (own) => {
        const found = await getProject(auth.actor, projectId);
        return (
          found &&
          project({ ...toAnswer(found), workspaceId: found.workspaceId }, own)
        );
      },
    );
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { version, ...change } = await parseBody(
      projectChangeSchema,
      request,
    );
    refuseTokenForGroup(auth.actor, change.responsibleGroupId);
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
      case "invalid_code":
        throw errors.invalidRequest(
          "The code needs two to six letters from A to Z or digits.",
          "code",
        );
      case "code_unavailable":
        throw errors.conflict("This code is not available.", "code");
      case "invalid_status":
        throw errors.invalidRequest(
          "'statusId' must name an active project status of the workspace.",
          "statusId",
        );
      case "invalid_lead":
        throw errors.invalidRequest(
          "'leadId' must name a member of the project.",
          "leadId",
        );
      case "invalid_period":
        throw errors.invalidRequest(
          "The target date lies before the start date.",
          "targetDate",
        );
      case "invalid_detail":
        throw errors.invalidRequest(
          `The value of '${result.field}' is not valid.`,
          result.field,
        );
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "unknown_group":
      case "role_not_assignable":
      case "last_manager":
        return throwResponsibleGroupRefusal(
          "project",
          result.status,
          "responsibleGroupId",
        );
    }
    return Response.json(toAnswer(result.project));
  },
);

export const DELETE = apiRoute({ access: "session" }, (context) => {
  const { projectId } = parseInput(
    projectParamsSchema,
    context.params,
    "parameter",
  );
  return answerPlaceDeletion(context, "project", projectId);
});
