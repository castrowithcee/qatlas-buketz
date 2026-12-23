import {
  pageFromFileParamsSchema,
  pageFromFileSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { createPage, prepareFilePage } from "@/lib/pages";
import {
  converting,
  reportNotes,
  throwContentRefusal,
} from "@/app/api/v1/pages/content-answer";
import { throwPageRefusal } from "@/app/api/v1/pages/refusal";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { fileId } = parseInput(
        pageFromFileParamsSchema,
        params,
        "parameter",
      );
      const input = await parseBody(pageFromFileSchema, request);
      const result = await converting(
        prepareFilePage(auth.actor, fileId, input),
      );
      if (result.status === "prepared") return result.draft;
      if (result.status === "blocked") throw errors.fileBlocked(result.threat);
      return throwContentRefusal(result);
    },
  },
  async ({ auth }, { place, page }) => {
    const result = await createPage(auth.actor, place, page);
    if (result.status === "unknown_target") return throwContentRefusal(result);
    if (result.status !== "created") return throwPageRefusal(result);
    return Response.json(
      { ...result.page, ...reportNotes(page.content) },
      { status: 201 },
    );
  },
);
