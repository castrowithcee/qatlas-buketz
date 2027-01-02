import { z } from "zod";
import {
  LIST_CORE_FIELDS,
  LIST_FIELDS,
  listCreationSchema,
} from "@/lib/api/endpoints/kataloge";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listQuery,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { createEntryList, listEntryLists } from "@/lib/catalogs/lists";
import { requestedListedCatalog, throwRefusal } from "../shared";

export const dynamic = "force-dynamic";

const cursorSchema = z.object({ id: z.uuid() });

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params: { catalog: rawCatalog, ...params } }) => {
    const catalog = requestedListedCatalog(rawCatalog);
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(
      listQuery(LIST_FIELDS, LIST_CORE_FIELDS),
      new URL(request.url),
    );
    const page = await listEntryLists(auth.actor, workspaceId, catalog, {
      limit: query.limit,
      after: query.cursor ? decodeCursor(query.cursor, cursorSchema).id : null,
    });
    if (!page) throw errors.notFound();
    const fields = selectFields(query.fields, LIST_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((list) => project(list, fields)),
      page.next ? encodeCursor({ id: page.next }) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params: { catalog: rawCatalog, ...params } }) => {
    const catalog = requestedListedCatalog(rawCatalog);
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(listCreationSchema, request);
    const result = await createEntryList(
      auth.actor,
      workspaceId,
      catalog,
      body,
    );
    switch (result.status) {
      case "created":
        return Response.json(result.list, { status: 201 });
      case "invalid_project":
        throw errors.invalidRequest(
          "'projectId' must name a project of this workspace.",
          "projectId",
        );
      case "invalid_source":
        throw errors.invalidRequest(
          "'copyOf' must name a list of this catalog.",
          "copyOf",
        );
      default:
        return throwRefusal(result.status);
    }
  },
);
