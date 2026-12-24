import { listPlaceFiles } from "@/app/api/v1/files/place";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { projectId } = parseInput(
    projectParamsSchema,
    context.params,
    "parameter",
  );
  return listPlaceFiles(
    context,
    { kind: "project", id: projectId },
    { search: true },
  );
});
