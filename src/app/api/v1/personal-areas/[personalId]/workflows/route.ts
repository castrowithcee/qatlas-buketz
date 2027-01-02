import { personalParamsSchema } from "@/lib/api/endpoints/persoenlich";
import { parseInput } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import {
  createPlaceWorkflow,
  listPlaceWorkflows,
} from "@/app/api/v1/workflows/place";

export const dynamic = "force-dynamic";

function place({ params }: ApiContext) {
  const { personalId } = parseInput(personalParamsSchema, params, "parameter");
  return { kind: "personal" as const, id: personalId };
}

export const GET = apiRoute({ access: "any" }, (context) =>
  listPlaceWorkflows(context, place(context)),
);

export const POST = apiRoute({ access: "any" }, (context) =>
  createPlaceWorkflow(context, place(context)),
);
