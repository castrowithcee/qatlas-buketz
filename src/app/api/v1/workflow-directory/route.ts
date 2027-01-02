import { apiRoute } from "@/lib/api/route";
import { WORKFLOW_DIRECTORY } from "@/lib/workflows/areas";
import { describeDirectory, loadWorkflowTexts } from "@/lib/workflows/texts";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async () =>
  Response.json(
    describeDirectory(WORKFLOW_DIRECTORY, await loadWorkflowTexts("en")),
  ),
);
