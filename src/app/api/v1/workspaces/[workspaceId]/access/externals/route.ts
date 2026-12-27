import {
  ACCESS_EXTERNAL_CORE_FIELDS,
  accessExternalListQuerySchema,
} from "@/lib/api/endpoints/zugriffsuebersicht";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  accessResponse,
  pageInput,
  throwAccessRefusal,
} from "@/app/api/v1/workspaces/[workspaceId]/access/answer";
import { listAccessExternals } from "@/lib/access";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(
      accessExternalListQuerySchema,
      new URL(request.url),
    );
    const result = await listAccessExternals(
      auth.actor,
      workspaceId,
      pageInput(query),
    );
    if (result.status !== "ok") return throwAccessRefusal(result.status);
    const { items, next, total, invitations, hidesPlaces } = result;
    return accessResponse(
      request,
      query,
      ACCESS_EXTERNAL_CORE_FIELDS,
      items,
      next,
      { total, invitations, hidesPlaces },
    );
  },
);
