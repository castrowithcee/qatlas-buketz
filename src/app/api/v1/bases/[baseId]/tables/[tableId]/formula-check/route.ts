import {
  baseFieldTableParamsSchema,
  baseFormulaCheckSchema,
} from "@/lib/api/endpoints/base-fields";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { checkBaseFormula } from "@/lib/bases";

export const dynamic = "force-dynamic";

// A POST only because of the length of a formula.
export const POST = apiRoute(
  { access: "any", idempotent: false },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const checked = await checkBaseFormula(
      auth.actor,
      baseId,
      tableId,
      await parseBody(baseFormulaCheckSchema, request),
    );
    if (checked.status === "no_entry") {
      throw errors.invalidRequest("Not an entry of this table.", "entryId");
    }
    if (checked.status !== "checked") {
      throw checked.status === "forbidden"
        ? errors.forbidden("The account may not manage this base.")
        : errors.notFound();
    }
    const { errors: found, inUse, result, preview } = checked;
    return Response.json({
      valid: found.length === 0 && inUse === null,
      errors: found,
      inUse,
      result,
      preview,
    });
  },
);
