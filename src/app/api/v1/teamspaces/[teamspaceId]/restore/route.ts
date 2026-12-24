import { answerPlaceRestoration } from "@/app/api/v1/place-trash";
import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "session" }, (context) => {
  const { teamspaceId } = parseInput(
    teamspaceParamsSchema,
    context.params,
    "parameter",
  );
  return answerPlaceRestoration(context, "teamspace", teamspaceId);
});
