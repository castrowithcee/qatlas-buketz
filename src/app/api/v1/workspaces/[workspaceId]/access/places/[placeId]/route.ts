import {
  ACCESS_TO_PLACE_CORE_FIELDS,
  accessToPlaceQuerySchema,
  accessPlaceParamsSchema,
} from "@/lib/api/endpoints/zugriffsuebersicht";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  accessResponse,
  pageInput,
  throwAccessRefusal,
} from "@/app/api/v1/workspaces/[workspaceId]/access/answer";
import { getPlaceAccess } from "@/lib/access";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, placeId } = parseInput(
      accessPlaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(accessToPlaceQuerySchema, new URL(request.url));
    const result = await getPlaceAccess(
      auth.actor,
      workspaceId,
      placeId,
      pageInput(query),
    );
    if (result.status !== "ok") return throwAccessRefusal(result.status);
    const { items, next, place, groups } = result;
    return accessResponse(
      request,
      query,
      ACCESS_TO_PLACE_CORE_FIELDS,
      items,
      next,
      { place, groups },
    );
  },
);
