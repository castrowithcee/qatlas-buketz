import { mentionableResponse } from "@/app/api/v1/mentionable";
import { baseEntryParamsSchema } from "@/lib/api/endpoints/base-entries";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { seesBaseEntry } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const ref = parseInput(baseEntryParamsSchema, params, "parameter");
    if (!(await seesBaseEntry(auth.actor, ref))) throw errors.notFound();
    return mentionableResponse(request, auth.actor, {
      kind: "base_entry",
      id: ref.entryId,
    });
  },
);
