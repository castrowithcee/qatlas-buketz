import { notExecuted } from "@/app/api/v1/page-imports/refusals";
import {
  ABSENT_ENTRY_FIELDS,
  absentEntryCursorSchema,
  absentEntryListQuerySchema,
  pageImportParamsSchema,
} from "@/lib/api/endpoints/seitenimport";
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
import { listAbsentEntries } from "@/lib/import/pages";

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
      absentEntryListQuerySchema,
      new URL(request.url),
    );
    const page = await listAbsentEntries(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, absentEntryCursorSchema).objectId
        : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "not_shown":
        throw notExecuted();
    }
    const selected = selectFields(fields, ABSENT_ENTRY_FIELDS);
    return listResponse(
      request,
      page.items.map((entry) => project(entry, selected)),
      page.next && encodeCursor({ objectId: page.next }),
      { version: page.version },
    );
  },
);
