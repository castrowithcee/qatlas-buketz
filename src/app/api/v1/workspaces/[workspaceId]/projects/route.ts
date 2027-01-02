import {
  PROJECT_CORE_FIELDS,
  projectCreationSchema,
  projectCursorSchema,
  projectListQuerySchema,
  projectOrder,
  workspaceParamsSchema,
} from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  createOwnProject,
  createProject,
  listProjectsPage,
} from "@/lib/projects";
import { toAnswer } from "@/app/api/v1/projects/answer";
import {
  refuseTokenForGroup,
  throwResponsibleGroupRefusal,
} from "@/app/api/v1/responsible-group";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const {
      limit,
      cursor,
      sort,
      order,
      fields: requested,
      responsibleGroupId,
      personalAreaId,
      ...filter
    } = parseQuery(projectListQuerySchema, new URL(request.url));
    const fields = selectFields(requested, PROJECT_CORE_FIELDS);
    const page = await listProjectsPage(auth.actor, workspaceId, {
      filter: {
        ...filter,
        responsibleGroup: responsibleGroupId,
        personalAreaId: personalAreaId ?? "any",
      },
      sort: projectOrder(sort),
      descending: order === "desc",
      limit,
      after: cursor
        ? decodeCursor(cursor, projectCursorSchema(sort, order))
        : null,
      members: fields.includes("members"),
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "invalid":
        throw errors.invalidRequest(page.message, page.field);
      case "invalid_cursor":
        throw errors.invalidRequest(
          "The cursor is not valid.",
          "cursor",
          "Request the start again without 'cursor'.",
        );
    }
    return listResponse(
      request,
      page.items.map(({ roleName, ...rest }) =>
        project({ ...rest, role: roleName }, fields),
      ),
      page.next ? encodeCursor({ sort, order, ...page.next }) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { name, personal, responsibleGroup, statusListId, typeListId } =
      await parseBody(projectCreationSchema, request);
    refuseTokenForGroup(auth.actor, responsibleGroup);
    const lists = { statuses: statusListId, "task-types": typeListId };
    const result = personal
      ? await createOwnProject(auth.actor, workspaceId, name, lists)
      : await createProject(
          auth.actor,
          workspaceId,
          name,
          responsibleGroup,
          undefined,
          lists,
        );
    switch (result.status) {
      case "created":
        return Response.json(toAnswer(result.project), { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden(
          personal
            ? "The account may not have a personal area in this workspace, or the token leaves it out."
            : "The account may not create projects in this workspace.",
        );
      case "invalid_name":
        throw errors.invalidRequest(
          "The name is empty or longer than 100 characters.",
          "name",
        );
      case "invalid_list": {
        const field =
          result.catalog === "statuses" ? "statusListId" : "typeListId";
        throw errors.invalidRequest(
          `'${field}' must name a list of the workspace.`,
          field,
        );
      }
      default:
        return throwResponsibleGroupRefusal(
          "project",
          result.status,
          "responsibleGroup",
        );
    }
  },
);
