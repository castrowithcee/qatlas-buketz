import type { Actor } from "@/lib/auth/actor";
import { isId } from "@/lib/automations/rules";
import { withActingAccount } from "@/lib/db";
import type { PlaceKind } from "@/lib/permissions";
import {
  entryActor,
  instant,
  micros,
  restorableUntil,
  utcDate,
  type EntryActor,
} from "@/lib/tasks/sql";
import {
  publicationSql,
  STATE_SQL,
  toState,
  triggerOfTypes,
  type StateRow,
  type WorkflowPlace,
  type WorkflowState,
} from "./operations";
import {
  refuseWorkflows,
  withWorkflowTrash,
  type WorkflowRefusal,
} from "./write";

/**
 * Lists of workflows, and where one is. Row level security shows workflows only to who manages their place, so that
 * a list across places holds nothing of other places.
 */

/** Where the actor finds the workflow, null when it does not. `trashed`: in the trash. */
export function locateWorkflow(
  actor: Actor,
  id: string,
  trashed = false,
): Promise<WorkflowPlace | null> {
  if (!isId(id)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const find = async () =>
      (
        await client.query<{ kind: PlaceKind; id: string }>(
          `SELECT p.kind, p.id FROM automation a JOIN place p ON p.id = a.place_id
            WHERE a.id = $1 AND (a.deleted_at IS NOT NULL) = $2`,
          [id, trashed],
        )
      ).rows[0] ?? null;
    return trashed ? withWorkflowTrash(client, find) : find();
  });
}

/** The time in microseconds and the id of the last one of a page. */
export type WorkflowCursor = { key: string; id: string };
type Page<T, C> = { status: "ok"; items: T[]; next: C | null };
type PageInput<C> = { limit: number; after: C | null };

/** One extra row tells whether another page follows. */
function pageOf<R, T, C>(
  rows: R[],
  limit: number,
  item: (row: R) => T,
  cursor: (row: R) => C,
): Page<T, C> {
  const shown = rows.slice(0, limit);
  return {
    status: "ok",
    items: shown.map(item),
    next: rows.length > limit ? cursor(shown.at(-1)!) : null,
  };
}

const CREATED = micros("a.created_at");
const selectStates = (
  column: "place_id" | "workspace_id",
) => `SELECT ${STATE_SQL}, ${CREATED}::text AS key FROM automation a
  WHERE a.${column} = $1 AND a.deleted_at IS NULL
    AND ($2::bigint IS NULL OR (${CREATED}, a.id) > ($2::bigint, $3::uuid))
  ORDER BY a.created_at, a.id LIMIT $4`;

const statePage = (
  rows: (StateRow & { key: string })[],
  limit: number,
): Page<WorkflowState, WorkflowCursor> =>
  pageOf(
    rows,
    limit,
    ({ key, ...row }) => {
      void key;
      return toState(row);
    },
    ({ key, id }) => ({ key, id }),
  );

const parameters = (of: string, input: PageInput<WorkflowCursor>) => [
  of,
  input.after?.key ?? null,
  input.after?.id ?? null,
  input.limit + 1,
];

/** Those of a place, the oldest first. */
export function listWorkflows(
  actor: Actor,
  { kind, id: placeId }: WorkflowPlace,
  input: PageInput<WorkflowCursor>,
): Promise<Page<WorkflowState, WorkflowCursor> | WorkflowRefusal> {
  return withActingAccount<
    Page<WorkflowState, WorkflowCursor> | WorkflowRefusal
  >(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind, placeId, "read");
    if (refused) return refused;
    const { rows } = await client.query<StateRow & { key: string }>(
      selectStates("place_id"),
      parameters(placeId, input),
    );
    return statePage(rows, input.limit);
  });
}

/** Those of all places of a workspace that the actor manages. Null when it is no member. */
export function listWorkspaceWorkflows(
  actor: Actor,
  workspaceId: string,
  input: PageInput<WorkflowCursor>,
): Promise<Page<WorkflowState, WorkflowCursor> | null> {
  if (!isId(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows: asked } = await client.query<{ member: boolean }>(
      "SELECT app.is_workspace_member($1) AS member",
      [workspaceId],
    );
    if (!asked[0]!.member) return null;
    const { rows } = await client.query<StateRow & { key: string }>(
      selectStates("workspace_id"),
      parameters(workspaceId, input),
    );
    return statePage(rows, input.limit);
  });
}

export type TrashedWorkflow = {
  id: string;
  name: string;
  trigger: string | null;
  deletedAt: string;
  /** Calendar date in UTC. */
  deletedOn: string;
  deletedBy: EntryActor | null;
  /** Null while nothing ends it. */
  restorableUntil: string | null;
  version: number;
};

/** Those in the trash of a place, the last deleted first. */
export function listTrashedWorkflows(
  actor: Actor,
  { kind, id: placeId }: WorkflowPlace,
  input: PageInput<WorkflowCursor>,
): Promise<Page<TrashedWorkflow, WorkflowCursor> | WorkflowRefusal> {
  type Row = Omit<TrashedWorkflow, "trigger"> & {
    stepTypes: string[];
    key: string;
  };
  const key = micros("a.deleted_at");
  return withActingAccount<
    Page<TrashedWorkflow, WorkflowCursor> | WorkflowRefusal
  >(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind, placeId, "read");
    if (refused) return refused;
    const { rows } = await withWorkflowTrash(client, () =>
      client.query<Row>(
        `SELECT a.id, a.name,
                ARRAY(SELECT s ->> 'type' FROM jsonb_array_elements(COALESCE(a.published, a.draft) -> 'steps') s)
                  AS "stepTypes",
                ${instant("a.deleted_at")} AS "deletedAt", ${utcDate("a.deleted_at")} AS "deletedOn",
                ${entryActor("a", "deleted_by", "deleted_token_name")} AS "deletedBy",
                ${restorableUntil("a.workspace_id", "a.deleted_at")} AS "restorableUntil", a.version,
                ${key}::text AS key
           FROM automation a
          WHERE a.place_id = $1 AND a.deleted_at IS NOT NULL
            AND ($2::bigint IS NULL OR (${key}, a.id) < ($2::bigint, $3::uuid))
          ORDER BY a.deleted_at DESC, a.id DESC LIMIT $4`,
        parameters(placeId, input),
      ),
    );
    return pageOf(
      rows,
      input.limit,
      ({ key, stepTypes, ...row }) => {
        void key;
        return { ...row, trigger: triggerOfTypes(stepTypes) };
      },
      ({ key, id }) => ({ key, id }),
    );
  });
}

export type WorkflowVersion = {
  number: number;
  publishedAt: string | null;
  publishedBy: { id: string; name: string } | null;
  tokenName: string | null;
};
export type VersionCursor = { number: number };

/** What was published, now and before, the latest first. */
export function listWorkflowVersions(
  actor: Actor,
  { kind, id: placeId }: WorkflowPlace,
  id: string,
  input: PageInput<VersionCursor>,
): Promise<Page<WorkflowVersion, VersionCursor> | WorkflowRefusal> {
  return withActingAccount<
    Page<WorkflowVersion, VersionCursor> | WorkflowRefusal
  >(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind, placeId, "read");
    if (refused) return refused;
    const there = await client.query(
      "SELECT 1 FROM automation WHERE id = $1 AND place_id = $2 AND deleted_at IS NULL",
      [id, placeId],
    );
    if (there.rowCount !== 1) return { status: "not_found" };
    const { rows } = await client.query<{
      number: number;
      about: Omit<WorkflowVersion, "number">;
    }>(
      `SELECT v.number, v.about FROM (
         SELECT a.published_number AS number, json_build_object(${publicationSql("a")}) AS about
           FROM automation a WHERE a.id = $1 AND a.published IS NOT NULL
         UNION ALL
         SELECT x.number, json_build_object(${publicationSql("x")})
           FROM automation_version x WHERE x.automation_id = $1) v
        WHERE $2::integer IS NULL OR v.number < $2
        ORDER BY v.number DESC LIMIT $3`,
      [id, input.after?.number ?? null, input.limit + 1],
    );
    return pageOf(
      rows,
      input.limit,
      ({ number, about }) => ({ number, ...about }),
      ({ number }) => ({ number }),
    );
  });
}
