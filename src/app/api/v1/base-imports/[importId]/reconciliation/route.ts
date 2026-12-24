import {
  BASE_RECONCILED_CORE_FIELDS,
  baseImportNumberSchema,
  baseImportParamsSchema,
  baseReconciledListQuerySchema,
} from "@/lib/api/endpoints/base-imports";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  listBaseReconciliation,
  type BaseReconciledItemField,
} from "@/lib/import/bases";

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
      baseReconciledListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseReconciliation(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, baseImportNumberSchema).number
        : null,
      table,
      outcome,
      withExceptions: exceptions !== undefined,
      fields: selectFields(
        fields,
        BASE_RECONCILED_CORE_FIELDS,
      ) as BaseReconciledItemField[],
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
    return listResponse(
      request,
      page.items,
      page.next === null ? null : encodeCursor({ number: page.next }),
      { version: page.version },
    );
  },
);
