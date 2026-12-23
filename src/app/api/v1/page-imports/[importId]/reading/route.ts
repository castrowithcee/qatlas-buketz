import { pageImportParamsSchema } from "@/lib/api/endpoints/seitenimport";
import { errors } from "@/lib/api/errors";
import { parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { requestReading } from "@/lib/import/pages";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      pageImportParamsSchema,
      params,
      "parameter",
    );
    const result = await requestReading(
      auth.actor,
      importId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "requested":
        return Response.json(result.import);
      case "not_found":
        throw errors.notFound();
      case "empty":
        throw errors.conflict(
          "Nothing was uploaded yet.",
          undefined,
          "Upload an archive or files first.",
        );
      case "read":
        throw errors.conflict(
          "The upload was read already.",
          undefined,
          "Go on with the mapping or the preview.",
        );
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
