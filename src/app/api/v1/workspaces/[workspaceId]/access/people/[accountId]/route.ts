import {
  ACCESS_OF_PERSON_CORE_FIELDS,
  accessOfPersonQuerySchema,
  accessPersonParamsSchema,
} from "@/lib/api/endpoints/zugriffsuebersicht";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  accessResponse,
  pageInput,
  throwAccessRefusal,
} from "@/app/api/v1/workspaces/[workspaceId]/access/answer";
import { getPersonAccess } from "@/lib/access";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, accountId } = parseInput(
      accessPersonParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(accessOfPersonQuerySchema, new URL(request.url));
    const result = await getPersonAccess(
      auth.actor,
      workspaceId,
      accountId,
      pageInput(query),
    );
    if (result.status !== "ok") return throwAccessRefusal(result.status);
    const { items, next, person, hidesPlaces } = result;
    return accessResponse(
      request,
      query,
      ACCESS_OF_PERSON_CORE_FIELDS,
      items,
      next,
      { person, hidesPlaces },
    );
  },
);
