import {
  BASE_MAPPING_FIELDS,
  baseImportNumberSchema,
  baseImportParamsSchema,
  baseMappingChangeSchema,
  baseMappingListQuerySchema,
} from "@/lib/api/endpoints/base-imports";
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
import { changeBaseMapping, listBaseMapping } from "@/lib/import/bases";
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
    const { limit, cursor, fields, kind, action, table } = parseQuery(
      baseMappingListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseMapping(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, baseImportNumberSchema).number
        : null,
      kind,
      action,
      table,
    });
    if (page.status !== "ok") throw refusedStep(page.status);
    const selected = selectFields(fields, BASE_MAPPING_FIELDS);
    return listResponse(
      request,
      page.items.map((entry) => project(entry, selected)),
      page.next === null ? null : encodeCursor({ number: page.next }),
      { version: page.version },
    );
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      baseImportParamsSchema,
      params,
      "parameter",
    );
    const { version, entries } = await parseBody(
      baseMappingChangeSchema,
      request,
    );
    const result = await changeBaseMapping(auth.actor, importId, {
      version: requestedVersion(request, version),
      entries,
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.import);
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        throw refusedStep(result.status);
    }
  },
);
