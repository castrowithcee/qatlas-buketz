import {
  NOTIFICATION_CORE_FIELDS,
  notificationCursorSchema,
  notificationListQuerySchema,
} from "@/lib/api/endpoints/zusammenarbeit";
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
  countUnreadNotifications,
  listNotifications,
} from "@/lib/notifications";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ request, auth }) => {
  const query = parseQuery(notificationListQuerySchema, new URL(request.url));
  const page = await listNotifications(auth.actor, {
    unread: query.unread === "true",
    limit: query.limit,
    after: query.cursor
      ? decodeCursor(query.cursor, notificationCursorSchema)
      : null,
  });
  const fields = selectFields(query.fields, NOTIFICATION_CORE_FIELDS);
  return listResponse(
    request,
    page.items.map((notification) => project(notification, fields)),
    page.next ? encodeCursor(page.next) : null,
    { unread: await countUnreadNotifications(auth.actor) },
  );
});
