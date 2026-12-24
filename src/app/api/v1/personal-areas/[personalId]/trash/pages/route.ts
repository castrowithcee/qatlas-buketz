import { personalParamsSchema } from "@/lib/api/endpoints/persoenlich";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { listPlaceTrash } from "@/app/api/v1/pages/trash";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { personalId } = parseInput(
    personalParamsSchema,
    context.params,
    "parameter",
  );
  return listPlaceTrash(context, { kind: "personal", id: personalId });
});
