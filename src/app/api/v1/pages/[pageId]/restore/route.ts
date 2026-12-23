import {
  pageParamsSchema,
  pageRestorationSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { targetPlace } from "@/app/api/v1/pages/place";
import { throwPlaceMoveRefusal } from "@/app/api/v1/pages/refusal";
import { restorePage } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { version, ...target } = await parseBody(
      pageRestorationSchema,
      request,
    );
    const result = await restorePage(
      auth.actor,
      pageId,
      requestedVersion(request, version),
      target.projectId || target.teamspaceId ? targetPlace(target) : undefined,
    );
    switch (result.status) {
      case "restored":
        return Response.json(result.page);
      case "not_found":
        throw errors.notFound("The page is not in the trash.");
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwPlaceMoveRefusal(result);
    }
  },
);
