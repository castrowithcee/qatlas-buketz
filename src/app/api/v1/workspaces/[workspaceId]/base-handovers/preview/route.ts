import { readerAnswer } from "@/app/api/v1/pages/place";
import { baseHandoverPreviewRequestSchema } from "@/lib/api/endpoints/uebergabe";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewBaseHandover } from "@/lib/bases";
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
    const { bases, ...choice } = await parseBody(
      baseHandoverPreviewRequestSchema,
      request,
    );
    const result = await previewBaseHandover(
      auth.actor,
      workspaceId,
      bases,
      choice,
    );
    if (result.status !== "ok") return throwHandoverRefusal(result, "bases");
    return Response.json({
      bases: result.bases,
      newReaders: result.newReaders.map(readerAnswer),
      losingReaders: result.losingReaders.map(readerAnswer),
      newHistoryReaders: result.newHistoryReaders.map(readerAnswer),
      staysPrivate: result.staysPrivate,
      endingAppAccess: result.endingAppAccess,
    });
  },
);
