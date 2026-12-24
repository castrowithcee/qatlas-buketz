import {
  notificationSettingChangeSchema,
  notificationSettingParamsSchema,
} from "@/lib/api/endpoints/zusammenarbeit";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { setNotificationSetting } from "@/lib/notifications";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { event } = parseInput(
      notificationSettingParamsSchema,
      params,
      "parameter",
    );
    const change = await parseBody(notificationSettingChangeSchema, request);
    return Response.json(
      await setNotificationSetting(auth.actor, event, change),
    );
  },
);
