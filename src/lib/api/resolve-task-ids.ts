import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  parseShortId,
  selectByShortId,
  toResolved,
  withTrash,
  type ShortIdMatch,
  type ShortIdScope,
} from "@/lib/tasks";
import type { Endpoint } from "./contract";
import { errors } from "./errors";
import type { ApiContext } from "./route";
import { namesTasks, replaceIn, type IdOf, type Means } from "./task-ids";

/**
 * Puts the ids of tasks into a request that names some by their short ids, at the places that its schemas mark. So
 * every operation knows ids alone and checks the rights by them once more.
 *
 * What leads to no task that the caller sees becomes an id that nobody has. The answer is then that for an
 * unknown id, and says nothing about a hidden task or a misspelled short id.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Wanted = { text: string; field: string } & Means;
/** More would be no call that a person or an agent makes. */
const MAX_SHORT_IDS = 1000;

async function selectTaskLinks(
  client: PoolClient,
  fieldIds: string[],
): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT field_id AS id FROM base_link WHERE target_kind = 'task' AND field_id = ANY ($1::uuid[])",
    [fieldIds],
  );
  return new Set(rows.map(({ id }) => id));
}

const keyOf = (text: string, { deleted, fieldId }: Means) =>
  `${deleted ? "deleted" : (fieldId?.toLowerCase() ?? "")} ${text}`;

/** The ids of what is wanted, by keyOf. */
function selectIds(
  actor: Actor,
  wanted: Map<string, Wanted>,
  scopeOf: ScopeOf,
): Promise<Map<string, string>> {
  return withActingAccount(actor, async (client) => {
    const ids = new Map<string, string>();
    const fieldIds = [...wanted.values()].flatMap(({ fieldId }) =>
      fieldId && UUID.test(fieldId) ? [fieldId] : [],
    );
    const links =
      fieldIds.length > 0 ? await selectTaskLinks(client, fieldIds) : null;
    const asked = [...wanted].filter(([key, { text, fieldId }]) => {
      if (!fieldId || links?.has(fieldId.toLowerCase())) return true;
      // Only looks like a short id, such as an option or a text.
      ids.set(key, text);
      return false;
    });
    if (asked.length === 0) return ids;
    const scope = await scopeOf(client);
    const select = async (deleted: boolean) => {
      const texts = asked
        .filter(([, one]) => (one.deleted ?? false) === deleted)
        .map(([, { text }]) => text);
      if (!scope || texts.length === 0)
        return new Map<string, ShortIdMatch[]>();
      const search = () =>
        selectByShortId(client, texts, { ...scope, deleted });
      return deleted ? withTrash(client, search) : search();
    };
    const found = { live: await select(false), deleted: await select(true) };
    for (const [key, { text, field, deleted }] of asked) {
      const result = toResolved(
        (deleted ? found.deleted : found.live).get(text),
        scope ?? undefined,
      );
      if (result.status === "ambiguous") {
        throw errors.ambiguousShortId(result.tasks, field);
      }
      ids.set(
        key,
        result.status === "found" ? result.task.taskId : randomUUID(),
      );
    }
    return ids;
  });
}

type ScopeOf = (client: PoolClient) => Promise<ShortIdScope | null>;

/** What `replace` makes of a value once it knows the ids, null when it names no task by a short id. */
async function resolved<T>(
  actor: Actor,
  replace: (idOf: (path: string[]) => IdOf) => T,
  scopeOf: ScopeOf,
): Promise<T | null> {
  const wanted = new Map<string, Wanted>();
  replace((path) => (text, means = {}) => {
    // In a field of a base it can be any other text.
    if (!UUID.test(text) && (!means.fieldId || parseShortId(text))) {
      const key = keyOf(text, means);
      if (!wanted.has(key)) {
        wanted.set(key, { text, field: path.join("."), ...means });
      }
    }
    return text;
  });
  if (wanted.size === 0) return null;
  if (wanted.size > MAX_SHORT_IDS) {
    throw errors.invalidRequest(
      `More than ${MAX_SHORT_IDS} short ids in one request.`,
    );
  }
  const ids = await selectIds(actor, wanted, scopeOf);
  return replace(
    () =>
      (text, means = {}) =>
        ids.get(keyOf(text, means)) ?? text,
  );
}

/** What a path parameter says of the workspace. */
const WORKSPACE_OF = {
  projectId: "place",
  teamspaceId: "place",
  baseId: "place",
  personalId: "place",
  pageId: "page",
  boardId: "board",
  taskId: "task",
} as const;

/** Where the short ids of a call count, null when its path names what the caller does not see. */
const scopeOf =
  (path: string, params: ApiContext["params"]): ScopeOf =>
  async (client) => {
    const { workspaceId } = params;
    if (typeof workspaceId === "string") return { workspaceId };
    for (const [name, table] of Object.entries(WORKSPACE_OF)) {
      const id = params[name];
      if (typeof id !== "string" || !UUID.test(id)) continue;
      const { rows } = await client.query<{ workspaceId: string }>(
        `SELECT workspace_id AS "workspaceId" FROM ${table} WHERE id = $1`,
        [id],
      );
      if (!rows[0]) return null;
      return {
        ...rows[0],
        // In /tasks/{taskId}/projects/{projectId} it is where the task goes, not where it is.
        ...(path.startsWith("/api/v1/projects/") && { projectId: id }),
      };
    }
    return {};
  };

/** The call with ids wherever it names a task by its short id. One with ids alone costs no query. */
export async function withTaskIds(
  context: ApiContext,
  { path, params: inPath, query, body }: Endpoint,
): Promise<ApiContext> {
  const { actor } = context.auth;
  let { params, request } = context;

  // One after the other: the task {taskId} says in which workspace the next one is.
  for (const [name, schema] of Object.entries(inPath?.shape ?? {})) {
    const id = await resolved(
      actor,
      (idOf) =>
        replaceIn(schema as z.ZodType, params[name], idOf, [name], params),
      scopeOf(path, params),
    );
    if (typeof id === "string") params = { ...params, [name]: id };
  }

  const scope = scopeOf(path, params);
  if (query && namesTasks(query)) {
    const url = new URL(request.url);
    const sent = Object.fromEntries(url.searchParams);
    const named = await resolved(
      actor,
      (idOf) => replaceIn(query, sent, idOf) as typeof sent,
      scope,
    );
    for (const [name, value] of Object.entries(named ?? {})) {
      if (value !== sent[name]) url.searchParams.set(name, value);
    }
    if (named) {
      const { method, headers, signal } = request;
      request = new Request(url, { method, headers, signal });
    }
  }
  if (body && body !== "binary" && namesTasks(body)) {
    const sent = await readJson(request);
    const named = await resolved(
      actor,
      (idOf) => replaceIn(body, sent, idOf),
      scope,
    );
    if (named) {
      const { url, method, headers } = request;
      request = new Request(url, {
        method,
        headers,
        body: JSON.stringify(named),
      });
    }
  }
  return { ...context, params, request };
}

const LONG_BODY = 100_000;
const LIKE_SHORT_ID = /"\s*(?:[a-z0-9]{2,6}-)?[1-9]\d{0,8}\s*"/i;

/** Undefined for a body that the handler will refuse or read in another format, and for a long one without short ids. */
async function readJson(request: Request): Promise<unknown> {
  const text = await request.clone().text();
  if (text.length > LONG_BODY && !LIKE_SHORT_ID.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
