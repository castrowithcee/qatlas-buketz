import {
  fieldCursorSchema,
  OPTION_CORE_FIELDS,
} from "@/lib/api/endpoints/felder";
import {
  PAGE_FIELD_FIELDS,
  pageFieldListQuerySchema,
  pageParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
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
import { listPageFields } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const query = parseQuery(pageFieldListQuerySchema, new URL(request.url));
    const found = await listPageFields(auth.actor, pageId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, fieldCursorSchema)
        : null,
    });
    if (!found) throw errors.notFound();
    const fields = selectFields(query.fields, PAGE_FIELD_FIELDS);
    return listResponse(
      request,
      found.items.map(({ options, ...field }) =>
        project(
          {
            ...field,
            options:
              options?.map((option) => project(option, OPTION_CORE_FIELDS)) ??
              null,
          },
          fields,
        ),
      ),
      found.next && encodeCursor(found.next),
    );
  },
);
