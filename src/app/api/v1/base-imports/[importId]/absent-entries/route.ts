import {
  ABSENT_BASE_ENTRY_FIELDS,
  absentBaseEntryCursorSchema,
  absentBaseEntryListQuerySchema,
  baseImportParamsSchema,
} from "@/lib/api/endpoints/base-imports";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listAbsentBaseEntries } from "@/lib/import/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      baseImportParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      absentBaseEntryListQuerySchema,
      new URL(request.url),
    );
    const page = await listAbsentBaseEntries(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, absentBaseEntryCursorSchema).entryId
        : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "not_shown":
        throw errors.conflict(
          "The import is not executed.",
          undefined,
          "Read the status of the import. Wait while it is executing, otherwise execute its preview first.",
        );
    }
    const selected = selectFields(fields, ABSENT_BASE_ENTRY_FIELDS);
    return listResponse(
      request,
      page.items.map((entry) => project(entry, selected)),
      page.next && encodeCursor({ entryId: page.next }),
      { version: page.version },
    );
  },
);
