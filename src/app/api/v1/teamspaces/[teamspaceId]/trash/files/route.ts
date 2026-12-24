import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { listPlaceFileTrash } from "@/app/api/v1/files/trash";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { teamspaceId } = parseInput(
    teamspaceParamsSchema,
    context.params,
    "parameter",
  );
  return listPlaceFileTrash(context, { kind: "teamspace", id: teamspaceId });
});
