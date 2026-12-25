import { versionCursorSchema } from "@/lib/api/endpoints/aufgaben";
import {
  PAGE_VERSION_CORE_FIELDS,
  pageParamsSchema,
  pageVersionCreationSchema,
  pageVersionListQuerySchema,
} from "@/lib/api/endpoints/projektwissen";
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
import { converting } from "@/app/api/v1/pages/content-answer";
import { throwVersionRefusal } from "@/app/api/v1/pages/refusal";
import {
  listPageVersions,
  prepareNamedVersion,
  saveNamedVersion,
} from "@/lib/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { limit, cursor, fields, order } = parseQuery(
      pageVersionListQuerySchema,
      new URL(request.url),
    );
    const result = await listPageVersions(auth.actor, pageId, {
      descending: order === "desc",
      limit,
      after: cursor
        ? decodeCursor(cursor, versionCursorSchema(order)).number
        : null,
    });
    if (result.status !== "ok") return throwVersionRefusal(result);
    const selected = selectFields(fields, PAGE_VERSION_CORE_FIELDS);
    return listResponse(
      request,
      result.items.map((version) => project(version, selected)),
      result.next ? encodeCursor({ order, number: result.next }) : null,
      { hiddenVersions: result.hidden },
    );
  },
);

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { pageId } = parseInput(pageParamsSchema, params, "parameter");
      const { name } = await parseBody(pageVersionCreationSchema, request);
      const result = await converting(
        prepareNamedVersion(auth.actor, pageId, name),
      );
      return result.status === "prepared"
        ? { pageId, version: result.version }
        : throwVersionRefusal(result);
    },
  },
  async ({ auth }, { pageId, version }) => {
    const result = await saveNamedVersion(auth.actor, pageId, version);
    if (result.status !== "saved") return throwVersionRefusal(result);
    return Response.json(result.version, { status: 201 });
  },
);
