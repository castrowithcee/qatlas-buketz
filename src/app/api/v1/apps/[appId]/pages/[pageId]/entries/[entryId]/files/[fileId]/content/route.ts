import { appFileContent } from "@/app/api/v1/apps/entries";
import { appEntryFileParamsSchema } from "@/lib/api/endpoints/app-entries";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ request, auth, params }) => {
  const { entryId, fileId, ...place } = parseInput(
    appEntryFileParamsSchema,
    params,
    "parameter",
  );
  return appFileContent(
    request,
    auth.actor,
    { ...place, blockId: null },
    entryId,
    fileId,
  );
});
