import { listPlaceTrash } from "@/app/api/v1/place-trash";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, (context) => {
  const { workspaceId } = parseInput(
    workspaceParamsSchema,
    context.params,
    "parameter",
  );
  return listPlaceTrash(context, workspaceId);
});
