import {
  importParamsSchema,
  previewCursorSchema,
  RECONCILED_CORE_FIELDS,
  reconciledListQuerySchema,
} from "@/lib/api/endpoints/uebernahme";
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
import { listReconciliation, type ReconciledField } from "@/lib/import";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(importParamsSchema, params, "parameter");
    const { limit, cursor, fields, outcome } = parseQuery(
      reconciledListQuerySchema,
      new URL(request.url),
    );
    const page = await listReconciliation(auth.actor, importId, {
      outcome,
      limit,
      after: cursor ? decodeCursor(cursor, previewCursorSchema).number : null,
      fields: selectFields(fields, RECONCILED_CORE_FIELDS) as ReconciledField[],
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
