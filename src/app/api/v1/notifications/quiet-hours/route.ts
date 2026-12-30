import { quietHoursSchema } from "@/lib/api/endpoints/zusammenarbeit";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getQuietHours, setQuietHours } from "@/lib/notifications";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth }) =>
  Response.json(await getQuietHours(auth.actor)),
);

export const PUT = apiRoute({ access: "any" }, async ({ request, auth }) =>
  Response.json(
    await setQuietHours(auth.actor, await parseBody(quietHoursSchema, request)),
  ),
);
