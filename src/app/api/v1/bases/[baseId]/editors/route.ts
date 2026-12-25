import { toAnswer } from "@/app/api/v1/bases/answer";
import { baseEditorsSchema } from "@/lib/api/endpoints/base-protection";
import { baseParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  BASE_EDITORS_MAX,
  restrictBase,
  unrestrictBase,
  type RestrictBaseResult,
} from "@/lib/bases";

export const dynamic = "force-dynamic";

function answer(result: RestrictBaseResult): Response {
  switch (result.status) {
    case "changed":
      return Response.json(toAnswer(result.base));
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not manage this base.");
    case "unknown_editor":
      throw errors.invalidRequest(
        "Nothing was changed. One of the accounts and groups does not exist, is hidden from this account or may not edit in the base.",
        "accounts",
        "Give them the right to edit in the base first, or leave them out.",
      );
    case "too_many":
      throw errors.invalidRequest(
        `Send at most ${BASE_EDITORS_MAX} accounts and groups together.`,
        "accounts",
      );
  }
}

export const PUT = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const input = await parseBody(baseEditorsSchema, request);
    return answer(await restrictBase(auth.actor, baseId, input));
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    return answer(await unrestrictBase(auth.actor, baseId));
  },
);
