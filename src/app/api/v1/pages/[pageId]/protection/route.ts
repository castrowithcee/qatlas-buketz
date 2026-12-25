import {
  pageParamsSchema,
  pageProtectionChangeSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwPageRefusal } from "@/app/api/v1/pages/refusal";
import { getPageProtection, protectPage } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { pageId } = parseInput(pageParamsSchema, params, "parameter");
  const state = await getPageProtection(auth.actor, pageId);
  if (!state) throw errors.notFound();
  return Response.json(state);
});

export const PUT = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { protection } = await parseBody(pageProtectionChangeSchema, request);
    const result = await protectPage(auth.actor, pageId, protection);
    return result.status === "changed"
      ? Response.json(result.page)
      : throwPageRefusal(result);
  },
);
