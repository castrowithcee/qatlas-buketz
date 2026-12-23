import { notificationsReadSchema } from "@/lib/api/endpoints/zusammenarbeit";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { markAllNotificationsRead } from "@/lib/notifications";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, async ({ request, auth }) => {
  const { upTo } = await parseBody(notificationsReadSchema, request);
  const marked = await markAllNotificationsRead(auth.actor, upTo);
  if (marked === null) {
    throw errors.invalidRequest("The notification does not exist.", "upTo");
  }
  return Response.json({ marked });
});
