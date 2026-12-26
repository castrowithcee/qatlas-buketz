import { listPlaceFiles } from "@/app/api/v1/files/place";
import { baseParamsSchema } from "@/lib/api/endpoints/bases";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { baseId } = parseInput(baseParamsSchema, context.params, "parameter");
  return listPlaceFiles(
    context,
    { kind: "base", id: baseId },
    { search: true },
  );
});
