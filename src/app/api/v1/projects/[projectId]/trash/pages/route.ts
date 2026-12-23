import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { listPlaceTrash } from "@/app/api/v1/pages/trash";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { projectId } = parseInput(
    projectParamsSchema,
    context.params,
    "parameter",
  );
  return listPlaceTrash(context, { kind: "project", id: projectId });
});
