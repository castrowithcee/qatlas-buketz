import { baseAppParamsSchema } from "@/lib/api/endpoints/apps";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { openBaseApp } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, appId } = parseInput(
    baseAppParamsSchema,
    params,
    "parameter",
  );
  const opened = await openBaseApp(auth.actor, baseId, appId);
  if (!opened) throw errors.notFound();
  return Response.json({ document: opened.app, views: opened.views });
});
