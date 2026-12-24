import {
  pageParamsSchema,
  pageRestorationSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { converting } from "@/app/api/v1/pages/content-answer";
import { filesAnswer } from "@/app/api/v1/pages/files-answer";
import { targetPlace } from "@/app/api/v1/pages/place";
import { throwPlaceMoveRefusal } from "@/app/api/v1/pages/refusal";
import { preparePageRestoration, restorePage } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { pageId } = parseInput(pageParamsSchema, params, "parameter");
      const body = await parseBody(pageRestorationSchema, request);
      const version = requestedVersion(request, body.version);
      // Where it was, no file changes its place.
      if (!body.projectId && !body.teamspaceId) return { pageId, version };
      const target = targetPlace(body);
      const { copyLeft } = body;
      const prepared = await converting(
        preparePageRestoration(auth.actor, pageId, target, version, copyLeft),
      );
      return { pageId, target, version, options: { copyLeft, prepared } };
    },
  },
  async ({ auth }, { pageId, version, target, options }) => {
    const result = await converting(
      restorePage(auth.actor, pageId, version, target, options),
    );
    switch (result.status) {
      case "restored":
        return Response.json({
          ...result.page,
          files: filesAnswer(result.files),
        });
      case "not_found":
        throw errors.notFound("The page is not in the trash.");
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwPlaceMoveRefusal(result);
    }
  },
);
