import {
  baseImportParamsSchema,
  baseReadingSchema,
} from "@/lib/api/endpoints/base-imports";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { requestBaseReading } from "@/lib/import/bases";
import { refusedStep } from "../../refusals";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      baseImportParamsSchema,
      params,
      "parameter",
    );
    const { version, csv } =
      (await request.clone().text()) === ""
        ? { version: undefined, csv: undefined }
        : await parseBody(baseReadingSchema, request);
    const result = await requestBaseReading(
      auth.actor,
      importId,
      requestedVersion(request, version),
      csv,
    );
    switch (result.status) {
      case "requested":
        return Response.json(result.import);
      case "not_found":
      case "closed":
        throw refusedStep(result.status);
      case "empty":
        throw errors.conflict(
          "Nothing was uploaded yet.",
          undefined,
          "Upload the file first.",
        );
      case "read":
        throw errors.conflict(
          "The upload was read already.",
          undefined,
          "Go on with the mapping or the preview.",
        );
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
