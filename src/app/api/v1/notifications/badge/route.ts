import { apiRoute } from "@/lib/api/route";
import { countBadge } from "@/lib/notifications/badge";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, async ({ auth }) =>
  Response.json({ count: await countBadge(auth.actor) }),
);
