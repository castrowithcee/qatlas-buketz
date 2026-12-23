import { csvAnalysisSchema } from "@/lib/api/endpoints/uebernahme";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { analyzeCsv, decodeCsv, refusedImport } from "@/lib/import";
import { readingCsv, requireImportSize } from "../../upload";

export const dynamic = "force-dynamic";

// The answer repeats parts of the file, so it must not be stored for repetitions.
export const POST = apiRoute(
  { access: "any", idempotent: false },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    switch ((await refusedImport(auth.actor, projectId))?.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
    }
    await requireImportSize(request);
    const { file, delimiter } = await parseBody(csvAnalysisSchema, request);
    return Response.json(
      readingCsv(() =>
        analyzeCsv(decodeCsv(Buffer.from(file, "base64")), delimiter),
      ),
    );
  },
);
