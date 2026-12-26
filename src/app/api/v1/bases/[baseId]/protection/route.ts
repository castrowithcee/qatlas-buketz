import { toAnswer } from "@/app/api/v1/bases/answer";
import { baseProtectionChangeSchema } from "@/lib/api/endpoints/base-protection";
import { baseParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getBaseProtection, protectBase } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId } = parseInput(baseParamsSchema, params, "parameter");
  const state = await getBaseProtection(auth.actor, baseId);
  if (!state) throw errors.notFound();
  return Response.json(state);
});

export const PUT = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const { protection } = await parseBody(baseProtectionChangeSchema, request);
    const result = await protectBase(auth.actor, baseId, protection);
    switch (result.status) {
      case "changed":
        return Response.json(toAnswer(result.base));
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this base.");
      case "restricted":
        throw errors.baseProtected("restricted");
    }
  },
);
