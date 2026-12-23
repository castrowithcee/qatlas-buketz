import {
  SYNONYM_CORE_FIELDS,
  synonymCreationSchema,
  synonymCursorSchema,
  synonymListQuerySchema,
} from "@/lib/api/endpoints/suche";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { createSynonym, listSynonymsPage } from "@/lib/search";
import { throwRefusal } from "./refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(synonymListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, SYNONYM_CORE_FIELDS);
    const page = await listSynonymsPage(auth.actor, workspaceId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, synonymCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((entry) => project(entry, fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { terms } = await parseBody(synonymCreationSchema, request);
    const result = await createSynonym(auth.actor, workspaceId, terms);
    if (result.status !== "created") return throwRefusal(result.status);
    return Response.json(result.synonym, { status: 201 });
  },
);
