import { listPlaceFiles } from "@/app/api/v1/files/place";
import { personalParamsSchema } from "@/lib/api/endpoints/persoenlich";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { personalId } = parseInput(
    personalParamsSchema,
    context.params,
    "parameter",
  );
  return listPlaceFiles(
    context,
    { kind: "personal", id: personalId },
    { search: true },
  );
});
