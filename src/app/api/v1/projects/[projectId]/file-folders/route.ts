import { createPlaceFolder } from "@/app/api/v1/file-folders/answer";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, (context) => {
  const { projectId } = parseInput(
    projectParamsSchema,
    context.params,
    "parameter",
  );
  return createPlaceFolder(context, { kind: "project", id: projectId });
});
