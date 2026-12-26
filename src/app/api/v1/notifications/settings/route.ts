import { apiRoute } from "@/lib/api/route";
import { getNotificationSettings } from "@/lib/notifications";
import { pushPublicKey } from "@/lib/notifications/push/devices";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth }) =>
  Response.json({
    events: await getNotificationSettings(auth.actor),
    pushPublicKey: await pushPublicKey(),
  }),
);
