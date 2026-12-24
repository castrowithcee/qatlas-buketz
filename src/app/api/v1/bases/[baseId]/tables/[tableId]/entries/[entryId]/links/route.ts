import { listHandler } from "@/app/api/v1/links";
import { baseEntryParamsSchema } from "@/lib/api/endpoints/base-entries";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { seesBaseEntry } from "@/lib/bases";

export const dynamic = "force-dynamic";

const list = listHandler("base_entry");

export const GET = apiRoute({ access: "any" }, async (context) => {
  const ref = parseInput(baseEntryParamsSchema, context.params, "parameter");
  if (!(await seesBaseEntry(context.auth.actor, ref))) throw errors.notFound();
  return list(context);
});
