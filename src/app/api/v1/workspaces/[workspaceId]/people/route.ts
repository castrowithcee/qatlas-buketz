import {
  PERSON_CORE_FIELDS,
  peopleCursorSchema,
  peopleListQuerySchema,
} from "@/lib/api/endpoints/people";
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
import { findWorkspacePeople } from "@/lib/people";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(peopleListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, PERSON_CORE_FIELDS);
    const page = await findWorkspacePeople(auth.actor, workspaceId, {
      text: query.q,
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, peopleCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((person) => project(person, fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);
