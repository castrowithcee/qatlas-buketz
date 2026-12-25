import { baseLayoutChangeSchema } from "@/lib/api/endpoints/base-layout";
import { baseParamsSchema } from "@/lib/api/endpoints/bases";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { archived } from "@/app/api/v1/bases/answer";
import { arrangeBaseDiagram, getBaseDiagram } from "@/lib/bases";
import type { Actor } from "@/lib/auth/actor";

export const dynamic = "force-dynamic";

async function layout(actor: Actor, baseId: string) {
  const diagram = await getBaseDiagram(actor, baseId);
  if (!diagram) throw errors.notFound();
  return Response.json({ positions: diagram.positions });
}

export const GET = apiRoute({ access: "any" }, ({ auth, params }) => {
  const { baseId } = parseInput(baseParamsSchema, params, "parameter");
  return layout(auth.actor, baseId);
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const { positions } = await parseBody(baseLayoutChangeSchema, request);
    const result = await arrangeBaseDiagram(auth.actor, baseId, {
      moved: positions,
    });
    switch (result.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not manage this base.");
      case "locked":
      case "restricted":
        throw errors.baseProtected(result.status);
      case "archived":
        throw archived();
      case "invalid_position":
        throw errors.invalidRequest(
          "A node is not a card of this base.",
          "positions",
        );
    }
    return layout(auth.actor, baseId);
  },
);
