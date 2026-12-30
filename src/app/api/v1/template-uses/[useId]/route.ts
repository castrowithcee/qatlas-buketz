import { templateUseParamsSchema } from "@/lib/api/endpoints/templates";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getTemplateUse } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { useId } = parseInput(templateUseParamsSchema, params, "parameter");
  const use = await getTemplateUse(auth.actor, useId);
  if (!use) throw errors.notFound();
  return Response.json(use);
});
