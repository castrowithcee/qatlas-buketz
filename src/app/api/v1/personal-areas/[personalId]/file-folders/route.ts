import { createPlaceFolder } from "@/app/api/v1/file-folders/answer";
import { personalParamsSchema } from "@/lib/api/endpoints/persoenlich";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, (context) => {
  const { personalId } = parseInput(
    personalParamsSchema,
    context.params,
    "parameter",
  );
  return createPlaceFolder(context, { kind: "personal", id: personalId });
});
