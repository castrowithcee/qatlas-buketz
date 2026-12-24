import { baseEntryParamsSchema } from "@/lib/api/endpoints/base-entries";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { baseEntryRefusal } from "@/app/api/v1/bases/answer";
import { duplicateBaseEntry } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const ref = parseInput(baseEntryParamsSchema, params, "parameter");
  const result = await duplicateBaseEntry(auth.actor, ref);
  if (!("entry" in result)) throw baseEntryRefusal(result);
  return Response.json(result.entry, { status: 201 });
});
