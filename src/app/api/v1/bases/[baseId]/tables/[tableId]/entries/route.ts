import { baseEntryCreationSchema } from "@/lib/api/endpoints/base-entries";
import {
  baseEntryCursorSchema,
  baseEntryFields,
  baseEntryListQuerySchema,
  baseEntryOrder,
  baseEntrySort,
} from "@/lib/api/endpoints/base-entry-query";
import { baseFieldTableParamsSchema } from "@/lib/api/endpoints/base-fields";
import { compactEntries } from "@/lib/api/entry-toon";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  invalidCursor,
  formattedResponse,
  parseQuery,
  project,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { baseEntryRefusal } from "@/app/api/v1/bases/answer";
import { createBaseEntry, listBaseEntries } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(baseEntryListQuerySchema, new URL(request.url));
    const sort = baseEntrySort(query.sort, query.order);
    const { fields, fieldIds } = baseEntryFields(query.fields);
    const page = await listBaseEntries(auth.actor, baseId, tableId, {
      filter: query.filter,
      withoutAccount: query.withoutAccount === "true",
      sort,
      fieldIds,
      descriptions: ["description", "descriptionRevision"].some((name) =>
        fields.includes(name),
      ),
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, baseEntryCursorSchema(tableId, sort))
        : null,
    });
    if (page.status === "not_found") throw errors.notFound();
    if (page.status === "too_slow") throw errors.calculationTooLong();
    if (page.status === "invalid") {
      throw page.field === "cursor"
        ? invalidCursor()
        : errors.invalidRequest(page.message, page.field);
    }
    const body = {
      data: page.items.map((entry) => project(entry, fields)),
      nextCursor:
        page.next &&
        encodeCursor({
          table: tableId.toLowerCase(),
          order: baseEntryOrder(sort),
          ...page.next,
        }),
      ...(page.pendingEntries ? { pendingEntries: page.pendingEntries } : {}),
    };
    return formattedResponse(request, body, compactEntries);
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(baseEntryCreationSchema, request);
    const result = await createBaseEntry(auth.actor, baseId, tableId, body);
    if (!("entry" in result)) throw baseEntryRefusal(result);
    return Response.json(result.entry, { status: 201 });
  },
);
