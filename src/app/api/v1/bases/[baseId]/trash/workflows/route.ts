import { baseParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import { listPlaceWorkflowTrash } from "@/app/api/v1/workflows/place";

export const dynamic = "force-dynamic";

function place({ params }: ApiContext) {
  const { baseId } = parseInput(baseParamsSchema, params, "parameter");
  return { kind: "base" as const, id: baseId };
}

export const GET = apiRoute({ access: "any" }, (context) =>
  listPlaceWorkflowTrash(context, place(context)),
);
