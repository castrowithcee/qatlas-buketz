import {
  SECTION_CORE_FIELDS,
  sectionCreationSchema,
  sectionListQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  positionCursorSchema,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { createSection, listSections } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      sectionListQuerySchema,
      new URL(request.url),
    );
    const page = await listSections(auth.actor, projectId, {
      limit,
      after: cursor ? decodeCursor(cursor, positionCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    const selected = selectFields(fields, SECTION_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((section) => project(section, selected)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const body = await parseBody(sectionCreationSchema, request);
    const result = await createSection(auth.actor, projectId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.section, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
      case "invalid_name":
        throw errors.invalidRequest("The name is empty or too long.", "name");
    }
  },
);
