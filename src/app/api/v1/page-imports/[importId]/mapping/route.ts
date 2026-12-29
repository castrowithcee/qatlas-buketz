import {
  executed,
  executing,
  notRead,
} from "@/app/api/v1/page-imports/refusals";
import {
  IMPORT_LABEL_FIELDS,
  pageImportNumberSchema,
  pageImportParamsSchema,
  pageMappingChangeSchema,
  importLabelListQuerySchema,
} from "@/lib/api/endpoints/seitenimport";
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
import { changePageMapping, listImportLabels } from "@/lib/import/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      pageImportParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      importLabelListQuerySchema,
      new URL(request.url),
    );
    const page = await listImportLabels(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, pageImportNumberSchema).number
        : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "not_read":
        throw notRead();
    }
    const selected = selectFields(fields, IMPORT_LABEL_FIELDS);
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
      pageImportParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      pageMappingChangeSchema,
      request,
    );
    const result = await changePageMapping(auth.actor, importId, {
      version: requestedVersion(request, version),
      ...change,
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.import);
      case "not_found":
        throw errors.notFound();
      case "not_read":
        throw notRead();
      case "executing":
        throw executing();
      case "executed":
        throw executed();
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
