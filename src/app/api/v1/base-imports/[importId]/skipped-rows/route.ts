import {
  baseImportNumberSchema,
  baseImportParamsSchema,
} from "@/lib/api/endpoints/base-imports";
import {
  SKIPPED_ROW_FIELDS,
  skippedRowListQuerySchema,
} from "@/lib/api/endpoints/uebernahme";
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
import { listSkippedBaseRows } from "@/lib/import/bases";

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
      skippedRowListQuerySchema,
      new URL(request.url),
    );
    const page = await listSkippedBaseRows(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, baseImportNumberSchema).number
        : null,
    });
    if (page.status === "not_found") throw errors.notFound();
    const selected = selectFields(fields, SKIPPED_ROW_FIELDS);
    return listResponse(
      request,
      page.items.map((row) => project(row, selected as (keyof typeof row)[])),
      page.next === null ? null : encodeCursor({ number: page.next }),
      { version: page.version },
    );
  },
);
