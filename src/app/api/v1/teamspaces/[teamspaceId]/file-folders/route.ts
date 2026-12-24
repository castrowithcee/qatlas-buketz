import { createPlaceFolder } from "@/app/api/v1/file-folders/answer";
import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, (context) => {
  const { teamspaceId } = parseInput(
    teamspaceParamsSchema,
    context.params,
    "parameter",
  );
  return createPlaceFolder(context, { kind: "teamspace", id: teamspaceId });
});
