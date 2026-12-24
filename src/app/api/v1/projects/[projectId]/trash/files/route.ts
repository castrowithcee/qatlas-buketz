import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { listPlaceFileTrash } from "@/app/api/v1/files/trash";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { projectId } = parseInput(
    projectParamsSchema,
    context.params,
    "parameter",
  );
  return listPlaceFileTrash(context, { kind: "project", id: projectId });
});
