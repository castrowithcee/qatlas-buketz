import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import {
  createPlacePage,
  listPlacePages,
  preparePlacePage,
} from "@/app/api/v1/pages/place";

export const dynamic = "force-dynamic";

function place({ params }: ApiContext) {
  const { teamspaceId } = parseInput(
    teamspaceParamsSchema,
    params,
    "parameter",
  );
  return { kind: "teamspace" as const, id: teamspaceId };
}

export const GET = apiRoute({ access: "any" }, (context) =>
  listPlacePages(context, place(context)),
);

export const POST = apiRoute(
  {
    access: "any",
    prepare: (context) => preparePlacePage(context, place(context)),
  },
  (context, page) => createPlacePage(context, place(context), page),
);
