import { pushDeviceParamsSchema } from "@/lib/api/endpoints/zusammenarbeit";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { removePushDevice } from "@/lib/notifications/push/devices";

export const dynamic = "force-dynamic";

export const DELETE = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { deviceId } = parseInput(
      pushDeviceParamsSchema,
      params,
      "parameter",
    );
    if (!(await removePushDevice(auth.actor, deviceId))) {
      throw errors.notFound();
    }
    return new Response(null, { status: 204 });
  },
);
