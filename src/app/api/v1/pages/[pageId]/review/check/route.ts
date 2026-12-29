import { pageReviewCheckSchema } from "@/lib/api/endpoints/page-reviews";
import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { checkPageReview } from "@/lib/pages";
import { reviewAnswer } from "../answer";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { version, dueOn } = await parseBody(pageReviewCheckSchema, request);
    return reviewAnswer(
      await checkPageReview(auth.actor, pageId, {
        version: requestedVersion(request, version),
        dueOn,
      }),
    );
  },
);
