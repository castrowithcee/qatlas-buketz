import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getSharedPage } from "@/lib/shares";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { pageId } = parseInput(pageParamsSchema, params, "parameter");
  const page = await getSharedPage(auth.actor, pageId);
  if (!page) throw errors.notFound();
  return Response.json(page);
});
