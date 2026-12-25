import { countNamed } from "@/lib/api/changes";
import { projectHandoverSchema } from "@/lib/api/endpoints/uebergabe";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { HANDOVER_MAX_PLACES } from "@/lib/places/handover-rules";
import { handOverProjects } from "@/lib/projects";
import { throwHandoverRefusal } from "../handover-refusal";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "session",
    changes: countNamed("projects", HANDOVER_MAX_PLACES),
  },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { projects, ...choice } = await parseBody(
      projectHandoverSchema,
      request,
    );
    const result = await handOverProjects(
      auth.actor,
      workspaceId,
      projects,
      choice,
    );
    if (result.status !== "handed_over")
      return throwHandoverRefusal(result, "projects");
    return Response.json({ projects: result.projects });
  },
);
