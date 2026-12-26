import { endingSharesAnswer, readerAnswer } from "@/app/api/v1/pages/place";
import { projectHandoverPreviewRequestSchema } from "@/lib/api/endpoints/uebergabe";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewProjectHandover } from "@/lib/projects";
import { throwHandoverRefusal } from "../../handover-refusal";

export const dynamic = "force-dynamic";

// A POST only because of the lists of ids.
export const POST = apiRoute(
  { access: "session", idempotent: false },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { projects, ...choice } = await parseBody(
      projectHandoverPreviewRequestSchema,
      request,
    );
    const result = await previewProjectHandover(
      auth.actor,
      workspaceId,
      projects,
      choice,
    );
    if (result.status !== "ok") return throwHandoverRefusal(result, "projects");
    const { tasks } = result;
    return Response.json({
      projects: result.projects,
      newReaders: result.newReaders.map(readerAnswer),
      losingReaders: result.losingReaders.map(readerAnswer),
      newHistoryReaders: result.newHistoryReaders.map(readerAnswer),
      endingShares: endingSharesAnswer(result.endingShares),
      tasks: {
        ...tasks,
        newReaders: tasks.newReaders.map(readerAnswer),
        losingReaders: tasks.losingReaders.map(readerAnswer),
      },
    });
  },
);
