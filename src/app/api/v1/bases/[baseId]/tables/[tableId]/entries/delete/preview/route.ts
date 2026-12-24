import { baseEntryIdListSchema } from "@/lib/api/endpoints/base-trash";
import { baseFieldTableParamsSchema } from "@/lib/api/endpoints/base-fields";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewAnswer } from "@/app/api/v1/bases/trash";
import { previewBaseEntriesDeletion } from "@/lib/bases";

export const dynamic = "force-dynamic";

// A POST only because of the list of ids.
export const POST = apiRoute(
  { access: "any", idempotent: false },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const { ids } = await parseBody(baseEntryIdListSchema, request);
    return previewAnswer(
      await previewBaseEntriesDeletion(auth.actor, baseId, tableId, ids),
      "edit",
    );
  },
);
