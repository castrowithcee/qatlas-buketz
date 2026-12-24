import {
  MENTIONABLE_CORE_FIELDS,
  mentionableCursorSchema,
  mentionableListQuerySchema,
} from "@/lib/api/endpoints/zusammenarbeit";
import { errors } from "@/lib/api/errors";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { Actor } from "@/lib/auth/actor";
import { listMentionable, type MentionPlace } from "@/lib/notifications";

/** The people who can be mentioned in a task, on a page or at an entry of a base. */
export async function mentionableResponse(
  request: Request,
  actor: Actor,
  place: MentionPlace,
): Promise<Response> {
  const query = parseQuery(mentionableListQuerySchema, new URL(request.url));
  const page = await listMentionable(actor, place, {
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
}
