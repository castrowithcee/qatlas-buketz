import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import { createPlacePage, listPlacePages } from "@/app/api/v1/pages/place";

export const dynamic = "force-dynamic";

function place({ params }: ApiContext) {
  const { projectId } = parseInput(projectParamsSchema, params, "parameter");
  return { kind: "project" as const, id: projectId };
}

export const GET = apiRoute({ access: "any" }, (context) =>
  listPlacePages(context, place(context)),
);

export const POST = apiRoute({ access: "any" }, (context) =>
  createPlacePage(context, place(context)),
);
