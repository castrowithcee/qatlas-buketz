import { personalParamsSchema } from "@/lib/api/endpoints/persoenlich";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { listPlaceBoardTrash } from "@/app/api/v1/boards/place";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { personalId } = parseInput(
    personalParamsSchema,
    context.params,
    "parameter",
  );
  return listPlaceBoardTrash(context, { kind: "personal", id: personalId });
});
