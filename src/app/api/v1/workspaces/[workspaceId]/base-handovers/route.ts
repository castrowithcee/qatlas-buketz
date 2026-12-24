import { countNamed } from "@/lib/api/changes";
import { baseHandoverSchema } from "@/lib/api/endpoints/uebergabe";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { handOverBases } from "@/lib/bases";
import { HANDOVER_MAX_PLACES } from "@/lib/places/handover-rules";
import { throwHandoverRefusal } from "../handover-refusal";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "session", changes: countNamed("bases", HANDOVER_MAX_PLACES) },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { bases, ...choice } = await parseBody(baseHandoverSchema, request);
    const result = await handOverBases(auth.actor, workspaceId, bases, choice);
    if (result.status !== "handed_over") {
      return throwHandoverRefusal(result, "bases");
    }
    return Response.json({ bases: result.bases });
  },
);
