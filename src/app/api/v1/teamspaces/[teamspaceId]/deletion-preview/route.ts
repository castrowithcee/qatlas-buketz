import { answerPlaceDeletionPreview } from "@/app/api/v1/place-trash";
import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, (context) => {
  const { teamspaceId } = parseInput(
    teamspaceParamsSchema,
    context.params,
    "parameter",
  );
  return answerPlaceDeletionPreview(context, "teamspace", teamspaceId);
});
