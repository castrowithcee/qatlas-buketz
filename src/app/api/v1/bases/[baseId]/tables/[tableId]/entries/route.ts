import { baseEntryCreationSchema } from "@/lib/api/endpoints/base-entries";
import { baseFieldTableParamsSchema } from "@/lib/api/endpoints/base-fields";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { baseEntryRefusal } from "@/app/api/v1/bases/answer";
import { createBaseEntry } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(baseEntryCreationSchema, request);
    const result = await createBaseEntry(auth.actor, baseId, tableId, body);
    if (!("entry" in result)) throw baseEntryRefusal(result);
    return Response.json(result.entry, { status: 201 });
  },
);
