import { baseTableParamsSchema } from "@/lib/api/endpoints/bases";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewAnswer } from "@/app/api/v1/bases/trash";
import { previewBaseTableDeletion } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, tableId } = parseInput(
    baseTableParamsSchema,
    params,
    "parameter",
  );
  return previewAnswer(
    await previewBaseTableDeletion(auth.actor, baseId, tableId),
    "manage",
  );
});
