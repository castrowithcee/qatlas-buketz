import {
  LINK_CORE_FIELDS,
  LINKING_ENTRY_CORE_FIELDS,
  linkCursorSchema,
  linkingEntryCursorSchema,
  linkingEntryListQuerySchema,
  linkListQuerySchema,
  pageLinkParamsSchema,
  taskLinkParamsSchema,
} from "@/lib/api/endpoints/verweise";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  DEFAULT_LIMIT,
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import type { Actor } from "@/lib/auth/actor";
import { listLinkingEntries } from "@/lib/bases";
import {
  addLink,
  listLinks,
  removeLink,
  type LinkKind,
  type LinkRefusal,
} from "@/lib/links";
import { z } from "zod";

/** The handlers for links, shared by the routes of tasks, pages and projects. */

const PARAMETER = {
  task: "taskId",
  page: "pageId",
  project: "projectId",
} as const;

const idOf = (kind: LinkKind, params: ApiContext["params"]) =>
  parseInput(z.object({ [PARAMETER[kind]]: z.uuid() }), params, "parameter")[
    PARAMETER[kind]
  ] as string;

export function listHandler(kind: LinkKind) {
  return async ({ request, auth, params }: ApiContext) => {
    const query = parseQuery(linkListQuerySchema, new URL(request.url));
    const list = await listLinks(auth.actor, kind, idOf(kind, params), {
      limit: query.limit,
      after: query.cursor ? decodeCursor(query.cursor, linkCursorSchema) : null,
    });
    if (!list) throw errors.notFound();
    const fields = selectFields(query.fields, LINK_CORE_FIELDS);
    return listResponse(
      request,
      list.items.map((item) => project(item, fields)),
      list.next ? encodeCursor(list.next) : null,
      { hidden: list.hidden },
    );
  };
}

export function listEntriesHandler(kind: LinkKind) {
  return async ({ request, auth, params }: ApiContext) => {
    const query = parseQuery(linkingEntryListQuerySchema, new URL(request.url));
    const list = await listLinkingEntries(
      auth.actor,
      kind,
      idOf(kind, params),
      {
        limit: query.limit,
        after: query.cursor
          ? decodeCursor(query.cursor, linkingEntryCursorSchema)
          : null,
      },
    );
    if (!list) throw errors.notFound();
    const fields = selectFields(query.fields, LINKING_ENTRY_CORE_FIELDS);
    return listResponse(
      request,
      list.items.map((item) => project(item, fields)),
      list.next ? encodeCursor(list.next) : null,
      { hidden: list.hidden },
    );
  };
}

/**
 * The answer of a single object with its links, when fields names them. load gets the other fields
 * and returns null for an object the actor does not see.
 */
export async function withLinks(
  actor: Actor,
  kind: LinkKind,
  id: string,
  requested: string[],
  load: (fields: string[]) => Promise<object | null>,
): Promise<Response> {
  const own = requested.filter((field) => field !== "links");
  // A query needs at least one column.
  const object = await load(own.length > 0 ? own : ["id"]);
  if (!object) throw errors.notFound();
  if (own.length === requested.length) return Response.json(object);
  const list = await listLinks(actor, kind, id, {
    limit: DEFAULT_LIMIT,
    after: null,
  });
  if (!list) throw errors.notFound();
  const links = {
    items: list.items,
    hidden: list.hidden,
    nextCursor: list.next ? encodeCursor(list.next) : null,
  };
  return Response.json({ ...(own.length > 0 && object), links });
}

function throwRefusal({ status }: LinkRefusal): never {
  switch (status) {
    case "not_found":
      throw errors.notFound();
    case "target_not_found":
      throw errors.notFound("There is no such page or task to link with.");
    case "forbidden":
      throw errors.forbidden(
        "The account may not edit either end of this link.",
      );
    case "other_workspace":
      throw errors.invalidRequest(
        "Both ends must belong to the same workspace.",
        "linkedId",
      );
    case "unsupported":
      throw errors.invalidRequest(
        "A page cannot link with itself.",
        "linkedId",
      );
  }
}

function endsOf(kind: "task" | "page", params: ApiContext["params"]) {
  if (kind === "task") {
    const { taskId, ...to } = parseInput(
      taskLinkParamsSchema,
      params,
      "parameter",
    );
    return { from: { kind, id: taskId }, to };
  }
  const { pageId, ...to } = parseInput(
    pageLinkParamsSchema,
    params,
    "parameter",
  );
  return { from: { kind, id: pageId }, to };
}

export function addHandler(kind: "task" | "page") {
  return async ({ auth, params }: ApiContext) => {
    const { from, to } = endsOf(kind, params);
    const result = await addLink(auth.actor, from, {
      kind: to.kind,
      id: to.linkedId,
    });
    if (result.status !== "ok") return throwRefusal(result);
    return Response.json(result.link);
  };
}

export function removeHandler(kind: "task" | "page") {
  return async ({ auth, params }: ApiContext) => {
    const { from, to } = endsOf(kind, params);
    const result = await removeLink(auth.actor, from, {
      kind: to.kind,
      id: to.linkedId,
    });
    switch (result.status) {
      case "removed":
        return new Response(null, { status: 204 });
      case "link_not_found":
        throw errors.notFound("There is no link by hand between the two.");
      default:
        return throwRefusal({ status: result.status });
    }
  };
}
