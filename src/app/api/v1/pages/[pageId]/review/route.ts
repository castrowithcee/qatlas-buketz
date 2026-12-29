import { pageReviewChangeSchema } from "@/lib/api/endpoints/page-reviews";
import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getPageReview, setPageReview } from "@/lib/pages";
import { reviewAnswer } from "./answer";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { pageId } = parseInput(pageParamsSchema, params, "parameter");
  const review = await getPageReview(auth.actor, pageId);
  if (!review) throw errors.notFound();
  return Response.json(review);
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { version, ...change } = await parseBody(
      pageReviewChangeSchema,
      request,
    );
    return reviewAnswer(
      await setPageReview(auth.actor, pageId, {
        ...change,
        version: requestedVersion(request, version),
      }),
    );
  },
);
