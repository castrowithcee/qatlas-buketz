import {
  SYMBOL_CORE_FIELDS,
  symbolCursorSchema,
  symbolListQuerySchema,
} from "@/lib/api/endpoints/symbole";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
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
import { listSymbolsPage } from "@/lib/symbols";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(symbolListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, SYMBOL_CORE_FIELDS);
    const page = await listSymbolsPage(auth.actor, workspaceId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, symbolCursorSchema).id
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((symbol) => project(symbol, fields)),
      page.next ? encodeCursor({ id: page.next }) : null,
    );
  },
);
