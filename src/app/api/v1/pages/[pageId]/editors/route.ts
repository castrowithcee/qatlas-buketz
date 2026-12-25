import {
  pageEditorsSchema,
  pageParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  PAGE_EDITORS_MAX,
  restrictPage,
  unrestrictPage,
  type RestrictPageResult,
} from "@/lib/pages";

export const dynamic = "force-dynamic";

function answer(result: RestrictPageResult): Response {
  switch (result.status) {
    case "changed":
      return Response.json(result.page);
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not manage this place.");
    case "unknown_editor":
      throw errors.invalidRequest(
        "Nothing was changed. One of the accounts and groups does not exist, is hidden from this account or may not edit the page.",
        "accounts",
        "Give them the right to edit in the place first, or leave them out.",
      );
    case "too_many":
      throw errors.invalidRequest(
        `Send at most ${PAGE_EDITORS_MAX} accounts and groups together.`,
        "accounts",
      );
  }
}

export const PUT = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const input = await parseBody(pageEditorsSchema, request);
    return answer(await restrictPage(auth.actor, pageId, input));
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    return answer(await unrestrictPage(auth.actor, pageId));
  },
);
