import {
  BASE_IMPORT_FILE_FIELDS,
  baseImportFileListQuerySchema,
  baseImportNumberSchema,
  baseImportParamsSchema,
} from "@/lib/api/endpoints/base-imports";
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
import { listBaseImportFiles } from "@/lib/import/bases";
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
    const { limit, cursor, fields, state } = parseQuery(
      baseImportFileListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseImportFiles(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, baseImportNumberSchema).number
        : null,
      state,
    });
    if (page.status !== "ok") throw refusedStep(page.status);
    const selected = selectFields(fields, BASE_IMPORT_FILE_FIELDS);
    return listResponse(
      request,
      page.items.map((file) => project(file, selected)),
      page.next === null ? null : encodeCursor({ number: page.next }),
      { version: page.version },
    );
  },
);
