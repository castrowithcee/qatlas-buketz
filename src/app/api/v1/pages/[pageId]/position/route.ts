import {
  pageParamsSchema,
  pagePositionSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwPageRefusal } from "@/app/api/v1/pages/refusal";
import { movePage } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { version, ...target } = await parseBody(pagePositionSchema, request);
    const result = await movePage(auth.actor, pageId, {
      ...target,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "moved":
        return Response.json(result.page);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "unknown_parent":
        throw errors.invalidRequest("Not a page of this place.", "parentId");
      case "invalid_after":
        throw errors.invalidRequest("Not another page of this level.", "after");
      case "cycle":
        throw errors.conflict(
          "The page would be below itself, directly or through other pages.",
          "parentId",
          "Move the parent out of this page first, or choose another one.",
        );
      default:
        return throwPageRefusal(result);
    }
  },
);
