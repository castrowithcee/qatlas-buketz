import { pressedResponse } from "@/lib/api/app-button";
import { appBlockParamsSchema } from "@/lib/api/endpoints/app-entries";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { pressAppButton } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const place = parseInput(appBlockParamsSchema, params, "parameter");
  return pressedResponse(await pressAppButton(auth.actor, place, null));
});
