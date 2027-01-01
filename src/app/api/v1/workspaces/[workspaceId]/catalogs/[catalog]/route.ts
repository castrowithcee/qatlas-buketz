import { catalogContracts } from "@/lib/api/endpoints/kataloge";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listQuery,
  listResponse,
  parseQuery,
  positionCursorSchema,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  createCatalogEntry,
  listCatalogPage,
  type NewCatalogEntry,
} from "@/lib/catalogs";
import { createPageType, listPageTypes } from "@/lib/pages/page-types";
import { requestedCatalog, throwRefusal } from "./shared";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params: { catalog: rawCatalog, ...params } }) => {
    const catalog = requestedCatalog(rawCatalog);
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { fields: allowed, coreFields } = catalogContracts[catalog];
    const query = parseQuery(
      listQuery(allowed, coreFields),
      new URL(request.url),
    );
    const fields = selectFields(query.fields, coreFields);
    const part = {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, positionCursorSchema)
        : null,
    };
    const page =
      catalog === "page-types"
        ? await listPageTypes(auth.actor, workspaceId, part)
        : await listCatalogPage(auth.actor, workspaceId, catalog, part);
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
  async ({ request, auth, params: { catalog: rawCatalog, ...params } }) => {
    const catalog = requestedCatalog(rawCatalog);
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(catalogContracts[catalog].creation, request);
    const result =
      catalog === "page-types"
        ? await createPageType(auth.actor, workspaceId, body.name)
        : await createCatalogEntry(auth.actor, workspaceId, {
            ...body,
            catalog,
          } as NewCatalogEntry);
    if (result.status === "exists") {
      const { id, name, version, active } = result.entry;
      throw errors.conflict(
        `A label named '${name}' exists already: id ${id}, version ${version}${active ? "" : ", deactivated"}.`,
        "name",
        active
          ? "Use that label instead of a second one."
          : "Use that label instead of a second one: reactivate it with active true.",
      );
    }
    if (result.status !== "created") return throwRefusal(result.status);
    return Response.json(result.entry, { status: 201 });
  },
);
