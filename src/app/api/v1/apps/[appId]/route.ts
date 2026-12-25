import { appParamsSchema } from "@/lib/api/endpoints/app-access";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { openApp } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { appId } = parseInput(appParamsSchema, params, "parameter");
  const app = await openApp(auth.actor, appId);
  if (!app) throw errors.notFound();
  return Response.json(app);
});
