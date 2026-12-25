import {
  appChoiceParamsSchema,
  appChoiceQuerySchema,
} from "@/lib/api/endpoints/app-forms";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listAppFormChoices } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { fieldId, ...place } = parseInput(
      appChoiceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(appChoiceQuerySchema, new URL(request.url));
    const found = await listAppFormChoices(auth.actor, place, fieldId, query);
    switch (found.status) {
      case "ok":
        return Response.json({ data: found.choices, more: found.more });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account only reads in this app.");
    }
  },
);
