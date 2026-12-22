import {
  EXECUTION_CORE_FIELDS,
  executionListQuerySchema,
  importParamsSchema,
  previewCursorSchema,
} from "@/lib/api/endpoints/uebernahme";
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
  listExecution,
  requestExecution,
  type ExecutionField,
} from "@/lib/import";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(importParamsSchema, params, "parameter");
    const { limit, cursor, fields, result } = parseQuery(
      executionListQuerySchema,
      new URL(request.url),
    );
    const page = await listExecution(auth.actor, importId, {
      result,
      limit,
      after: cursor ? decodeCursor(cursor, previewCursorSchema).number : null,
      fields: selectFields(fields, EXECUTION_CORE_FIELDS) as ExecutionField[],
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "not_shown":
        throw errors.conflict(
          "The current preview of the import was not executed.",
          undefined,
          "Read the status of the import. Once it is previewed, execute it with POST.",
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
    const { importId } = parseInput(importParamsSchema, params, "parameter");
    const result = await requestExecution(
      auth.actor,
      importId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "requested":
        return Response.json(result.import);
      case "not_found":
        throw errors.notFound();
      case "not_previewed":
        throw errors.conflict(
          "There is no complete preview to execute.",
          undefined,
          "Read the status of the import. Wait while it is previewing, otherwise request a preview first.",
        );
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
