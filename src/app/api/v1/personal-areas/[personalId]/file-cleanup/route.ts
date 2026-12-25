import { listCleanup } from "@/app/api/v1/files/cleanup/list";
import { personalParamsSchema } from "@/lib/api/endpoints/persoenlich";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { personalId } = parseInput(
    personalParamsSchema,
    context.params,
    "parameter",
  );
  return listCleanup(context, { kind: "personal", id: personalId });
});
