import { answerPlaceDeletionPreview } from "@/app/api/v1/place-trash";
import { baseParamsSchema } from "@/lib/api/endpoints/bases";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, (context) => {
  const { baseId } = parseInput(baseParamsSchema, context.params, "parameter");
  return answerPlaceDeletionPreview(context, "base", baseId);
});
