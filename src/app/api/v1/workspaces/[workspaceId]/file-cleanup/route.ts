import { listCleanup } from "@/app/api/v1/files/cleanup/list";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { workspaceId } = parseInput(
    workspaceParamsSchema,
    context.params,
    "parameter",
  );
  return listCleanup(context, { kind: "workspace", id: workspaceId });
});
