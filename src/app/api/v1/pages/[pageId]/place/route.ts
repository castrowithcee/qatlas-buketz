import {
  pageParamsSchema,
  pagePlaceSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { targetPlace } from "@/app/api/v1/pages/place";
import { throwPlaceMoveRefusal } from "@/app/api/v1/pages/refusal";
import { movePageToPlace } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { version, ...target } = await parseBody(pagePlaceSchema, request);
    const result = await movePageToPlace(
      auth.actor,
      pageId,
      targetPlace(target),
      requestedVersion(request, version),
    );
    switch (result.status) {
      case "moved":
        return Response.json(result.page);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "unknown_parent":
      case "invalid_after":
        throw new Error("Refused a position that was not asked for");
      default:
        return throwPlaceMoveRefusal(result);
    }
  },
);
