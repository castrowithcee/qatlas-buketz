import { taskParamsSchema } from "@/lib/api/endpoints/aufgaben";
import {
  MENTIONABLE_CORE_FIELDS,
  mentionableCursorSchema,
  mentionableListQuerySchema,
} from "@/lib/api/endpoints/zusammenarbeit";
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
import { listMentionable } from "@/lib/notifications";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const query = parseQuery(mentionableListQuerySchema, new URL(request.url));
    const page = await listMentionable(auth.actor, taskId, {
      name: query.name,
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, mentionableCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    const fields = selectFields(query.fields, MENTIONABLE_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((person) => project(person, fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);
