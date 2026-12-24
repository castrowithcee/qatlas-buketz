import {
  pageParamsSchema,
  pagePlaceSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { converting } from "@/app/api/v1/pages/content-answer";
import { filesAnswer } from "@/app/api/v1/pages/files-answer";
import { targetPlace } from "@/app/api/v1/pages/place";
import { throwPlaceMoveRefusal } from "@/app/api/v1/pages/refusal";
import { movePageToPlace, readPageFiles } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  {
    access: "any",
    prepare: ({ auth, params }) => {
      const { pageId } = parseInput(pageParamsSchema, params, "parameter");
      return converting(readPageFiles(auth.actor, pageId));
    },
  },
  async ({ request, auth, params }, read) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { version, ...target } = await parseBody(pagePlaceSchema, request);
    const result = await converting(
      movePageToPlace(
        auth.actor,
        pageId,
        targetPlace(target),
        requestedVersion(request, version),
        undefined,
        { read },
      ),
    );
    switch (result.status) {
      case "moved":
        return Response.json({
          ...result.page,
          files: filesAnswer(result.files),
        });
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
