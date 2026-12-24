import { converting } from "@/app/api/v1/pages/content-answer";
import { filesAnswer } from "@/app/api/v1/pages/files-answer";
import { namedPlace } from "@/app/api/v1/pages/place";
import { countNamed } from "@/lib/api/changes";
import { pagesMoveSchema } from "@/lib/api/endpoints/uebergabe";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  movePagesToPlace,
  PAGE_MOVE_MAX_NAMED,
  preparePagesMove,
} from "@/lib/pages";
import { throwPagesMoveRefusal } from "./request";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "any",
    changes: countNamed("pages", PAGE_MOVE_MAX_NAMED),
    prepare: async ({ request, auth }) => {
      const body = await parseBody(pagesMoveSchema, request);
      const { pages } = body;
      const target = namedPlace(body)!;
      const prepared = await converting(
        preparePagesMove(auth.actor, pages, target),
      );
      return { pages, target, prepared };
    },
  },
  async ({ auth }, { pages, target, prepared }) => {
    const result = await converting(
      movePagesToPlace(auth.actor, pages, target, prepared),
    );
    if (result.status !== "moved") return throwPagesMoveRefusal(result);
    return Response.json({
      pages: result.pages,
      total: result.total,
      files: filesAnswer(result.files),
    });
  },
);
