import {
  createPlacePageImport,
  listPlacePageImports,
} from "@/app/api/v1/page-imports/place";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";

export const dynamic = "force-dynamic";

const placeOf = ({ params }: ApiContext) => ({
  kind: "project" as const,
  id: parseInput(projectParamsSchema, params, "parameter").projectId,
});

export const GET = apiRoute({ access: "any" }, (context) =>
  listPlacePageImports(context, placeOf(context)),
);

export const POST = apiRoute({ access: "any" }, (context) =>
  createPlacePageImport(context, placeOf(context)),
);
