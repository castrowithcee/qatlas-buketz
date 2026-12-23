import {
  importParamsSchema,
  MAPPING_FIELDS,
  mappingChangeSchema,
  mappingCursorSchema,
  mappingListQuerySchema,
} from "@/lib/api/endpoints/uebernahme";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { changeMapping, listMapping } from "@/lib/import";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(importParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      mappingListQuerySchema,
      new URL(request.url),
    );
    const page = await listMapping(auth.actor, importId, {
      limit,
      after: cursor ? decodeCursor(cursor, mappingCursorSchema).after : null,
    });
    if (!page) throw errors.notFound();
    if (page === "invalid_cursor") {
      throw errors.invalidRequest(
        "The cursor is not valid.",
        "cursor",
        "Request the start again without 'cursor'.",
      );
    }
    const selected = selectFields(fields, MAPPING_FIELDS);
    return listResponse(
      request,
      page.items.map((entry) => project(entry, selected)),
      page.next && encodeCursor({ after: page.next }),
      { version: page.version },
    );
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(importParamsSchema, params, "parameter");
    const { version, entries } = await parseBody(mappingChangeSchema, request);
    const result = await changeMapping(auth.actor, importId, {
      version: requestedVersion(request, version),
      entries,
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.import);
      case "not_found":
        throw errors.notFound();
      case "executing":
        throw errors.conflict(
          "The import is being executed.",
          undefined,
          "Read its execution and wait until the status is executed. Request the execution again when it makes no progress.",
        );
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
