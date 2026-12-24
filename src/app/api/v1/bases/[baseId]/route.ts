import { baseChangeSchema, baseParamsSchema } from "@/lib/api/endpoints/bases";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { answerPlaceDeletion } from "@/app/api/v1/place-trash";
import { throwBaseRefusal, toAnswer } from "@/app/api/v1/bases/answer";
import { refuseTokenForGroup } from "@/app/api/v1/responsible-group";
import { changeBase, getBase } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId } = parseInput(baseParamsSchema, params, "parameter");
  const base = await getBase(auth.actor, baseId);
  if (!base) throw errors.notFound();
  return Response.json(toAnswer(base));
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const { version, ...change } = await parseBody(baseChangeSchema, request);
    refuseTokenForGroup(auth.actor, change.responsibleGroupId);
    const result = await changeBase(auth.actor, baseId, {
      ...change,
      version: requestedVersion(request, version),
    });
    if (result.status !== "changed") {
      return throwBaseRefusal(
        result,
        "The account may not manage this base.",
        "responsibleGroupId",
      );
    }
    return Response.json(toAnswer(result.base));
  },
);

export const DELETE = apiRoute({ access: "session" }, (context) => {
  const { baseId } = parseInput(baseParamsSchema, context.params, "parameter");
  return answerPlaceDeletion(context, "base", baseId);
});
