import {
  pageParamsSchema,
  pageProtectionSchema,
} from "@/lib/api/endpoints/projektwissen";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwPageRefusal } from "@/app/api/v1/pages/refusal";
import { protectPage } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { protection } = await parseBody(pageProtectionSchema, request);
    const result = await protectPage(auth.actor, pageId, protection);
    return result.status === "changed"
      ? Response.json(result.page)
      : throwPageRefusal(result);
  },
);
