import { baseParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import {
  createPlaceWorkflow,
  listPlaceWorkflows,
} from "@/app/api/v1/workflows/place";

export const dynamic = "force-dynamic";

function place({ params }: ApiContext) {
  const { baseId } = parseInput(baseParamsSchema, params, "parameter");
  return { kind: "base" as const, id: baseId };
}

export const GET = apiRoute({ access: "any" }, (context) =>
  listPlaceWorkflows(context, place(context)),
);

export const POST = apiRoute({ access: "any" }, (context) =>
  createPlaceWorkflow(context, place(context)),
);
