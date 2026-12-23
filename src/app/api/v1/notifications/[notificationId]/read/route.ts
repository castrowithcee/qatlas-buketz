import { notificationParamsSchema } from "@/lib/api/endpoints/zusammenarbeit";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { markNotificationRead } from "@/lib/notifications";

export const dynamic = "force-dynamic";

export const PUT = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { notificationId } = parseInput(
    notificationParamsSchema,
    params,
    "parameter",
  );
  if (!(await markNotificationRead(auth.actor, notificationId))) {
    throw errors.notFound();
  }
  return new Response(null, { status: 204 });
});
