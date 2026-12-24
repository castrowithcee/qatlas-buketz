import {
  BASE_PREVIEW_CORE_FIELDS,
  baseImportNumberSchema,
  baseImportParamsSchema,
  basePreviewListQuerySchema,
} from "@/lib/api/endpoints/base-imports";
import { errors } from "@/lib/api/errors";
import { parseInput, requestedVersion } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  listBasePreview,
  requestBasePreview,
  type BasePreviewField,
} from "@/lib/import/bases";
import { refusedStep } from "../../refusals";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      baseImportParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields, table, outcome, exceptions } = parseQuery(
      basePreviewListQuerySchema,
      new URL(request.url),
    );
    const page = await listBasePreview(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, baseImportNumberSchema).number
        : null,
      table,
      outcome,
      withExceptions: exceptions !== undefined,
      fields: selectFields(
        fields,
        BASE_PREVIEW_CORE_FIELDS,
      ) as BasePreviewField[],
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "not_shown":
        throw errors.conflict(
          "There is no complete preview for the current mapping.",
          undefined,
          "Read the status of the import. Wait while it is previewing, otherwise request the preview with POST.",
        );
    }
    return listResponse(
      request,
      page.items,
      page.next === null ? null : encodeCursor({ number: page.next }),
      { version: page.version },
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      baseImportParamsSchema,
      params,
      "parameter",
    );
    const result = await requestBasePreview(
      auth.actor,
      importId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "requested":
        return Response.json(result.import);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        throw refusedStep(result.status);
    }
  },
);
