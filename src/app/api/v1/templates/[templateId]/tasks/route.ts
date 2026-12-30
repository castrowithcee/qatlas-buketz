import {
  TEMPLATE_TASK_FIELDS,
  templateParamsSchema,
  templateTaskCursorSchema,
  templateTaskQuerySchema,
} from "@/lib/api/endpoints/templates";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listTemplateTasks } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { templateId } = parseInput(
      templateParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(templateTaskQuerySchema, new URL(request.url));
    const { limit, cursor } = query;
    const page = await listTemplateTasks(auth.actor, templateId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, templateTaskCursorSchema).position
        : null,
    });
    if (!page) throw errors.notFound();
    const fields = selectFields(query.fields, TEMPLATE_TASK_FIELDS);
    return listResponse(
      request,
      page.items.map((item) => project(item, fields)),
      page.next === null ? null : encodeCursor({ position: page.next }),
    );
  },
);
