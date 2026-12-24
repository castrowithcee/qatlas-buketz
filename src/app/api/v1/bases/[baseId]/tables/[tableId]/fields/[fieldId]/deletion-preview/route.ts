import { baseFieldParamsSchema } from "@/lib/api/endpoints/base-fields";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewAnswer } from "@/app/api/v1/bases/trash";
import { previewBaseFieldDeletion } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, tableId, fieldId } = parseInput(
    baseFieldParamsSchema,
    params,
    "parameter",
  );
  return previewAnswer(
    await previewBaseFieldDeletion(auth.actor, baseId, tableId, fieldId),
    "manage",
  );
});
