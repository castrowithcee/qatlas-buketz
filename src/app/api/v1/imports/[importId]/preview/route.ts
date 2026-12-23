import {
  importParamsSchema,
  PREVIEW_CORE_FIELDS,
  previewCursorSchema,
  previewListQuerySchema,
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
import { listPreview, requestPreview, type PreviewField } from "@/lib/import";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(importParamsSchema, params, "parameter");
    const { limit, cursor, fields, outcome } = parseQuery(
      previewListQuerySchema,
      new URL(request.url),
    );
    const page = await listPreview(auth.actor, importId, {
      outcome,
      limit,
      after: cursor ? decodeCursor(cursor, previewCursorSchema).number : null,
      fields: selectFields(fields, PREVIEW_CORE_FIELDS) as PreviewField[],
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
    const { importId } = parseInput(importParamsSchema, params, "parameter");
    const result = await requestPreview(
      auth.actor,
      importId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "requested":
        return Response.json(result.import);
      case "not_found":
        throw errors.notFound();
      case "executing":
        throw errors.conflict(
          "The import is being executed.",
          undefined,
          "Read its execution and wait until the status is executed. Request the execution again when it makes no progress.",
        );
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
