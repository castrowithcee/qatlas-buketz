import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { getProjectFields } from "@/lib/fields";
import { listProjectPeople, selectLists } from "@/lib/tasks";
import { lockImport, selectImportState, type ImportState } from "./index";
import type { LinkedTask } from "./links";
import {
  changeDecisions,
  keyOf,
  resolveMapping,
  type InvalidMapping,
  type MappedTask,
  type MappingDecision,
  type MappingEntry,
  type Targets,
} from "./mapping";

/**
 * The mapping of an import, read and set by the actor it belongs to. Setting it ends a preview,
 * complete or being made. While the import is executed it stays as it is.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What an import may refer to in its project, null when the actor does not see the project. */
export async function loadTargets(
  actor: Actor,
  { projectId, workspaceId }: { projectId: string; workspaceId: string },
): Promise<Targets | null> {
  const workspace = await getWorkspaceCatalogs(actor, workspaceId);
  const people = await listProjectPeople(actor, projectId);
  const lists = await withActingAccount(actor, (client) =>
    selectLists(client, { projectId }),
  );
  if (!workspace || !people || !lists) return null;
  const { catalogs } = workspace;
  const active = <T extends { active: boolean }>(entries: T[]) =>
    entries.filter((entry) => entry.active);
  const statuses = active(catalogs.statuses);
  const types = active(catalogs["task-types"]);
  const fields = await getProjectFields(actor, projectId, "task");
  return {
    status: statuses.filter(({ listId }) => listId === lists.status),
    type: types.filter(({ listId }) => listId === lists.type),
    unlisted: [
      ...statuses.filter(({ listId }) => listId !== lists.status),
      ...types.filter(({ listId }) => listId !== lists.type),
    ],
    label: active(catalogs.labels),
    person: people.filter(({ assignable }) => assignable),
    field: fields
      .filter(({ archived }) => !archived)
      .map(({ fieldId, name, type, options }) => ({
        id: fieldId,
        name,
        type,
        options: active(options),
      })),
  };
}

export type StoredMapping = {
  projectId: string;
  workspaceId: string;
  version: number;
  decisions: MappingDecision[];
  /** The tasks without their long texts. */
  tasks: (MappedTask & LinkedTask)[];
};

/** Null when the actor does not see the import. */
export async function selectMapping(
  client: PoolClient,
  importId: string,
): Promise<StoredMapping | null> {
  const found = await client.query<Omit<StoredMapping, "tasks">>(
    `SELECT project_id AS "projectId", workspace_id AS "workspaceId", version,
            COALESCE(mapping, '[]'::jsonb) AS decisions
       FROM task_import WHERE id = $1`,
    [importId],
  );
  if (!found.rows[0]) return null;
  const { rows } = await client.query<{ data: StoredMapping["tasks"][number] }>(
    `SELECT data - 'description' - 'comments' AS data
       FROM task_import_item WHERE import_id = $1 ORDER BY number`,
    [importId],
  );
  return { ...found.rows[0], tasks: rows.map(({ data }) => data) };
}

export type MappingPage = {
  items: MappingEntry[];
  /** Null on the last page. */
  next: string | null;
  /** Of the import. */
  version: number;
};

// The names themselves can be too long for a cursor.
const cursorOf = (entry: MappingEntry) =>
  createHash("sha256").update(keyOf(entry)).digest("base64url");

/** Every value the source names with its counterpart. Null as in getImport. */
export async function listMapping(
  actor: Actor,
  importId: string,
  input: { limit: number; after: string | null },
): Promise<MappingPage | "invalid_cursor" | null> {
  if (!UUID.test(importId)) return null;
  const stored = await withActingAccount(actor, (client) =>
    selectMapping(client, importId),
  );
  const targets = stored && (await loadTargets(actor, stored));
  if (!targets) return null;
  const entries = resolveMapping(stored.tasks, stored.decisions, targets);
  const start = input.after
    ? entries.findIndex((entry) => cursorOf(entry) === input.after) + 1
    : 0;
  // The value is gone, because its field is mapped to another one now.
  if (input.after && start === 0) return "invalid_cursor";
  const items = entries.slice(start, start + input.limit);
  return {
    items,
    next: start + input.limit < entries.length ? cursorOf(items.at(-1)!) : null,
    version: stored.version,
  };
}

export type ChangeMappingResult =
  | { status: "changed"; import: ImportState }
  | { status: "not_found" | "executing" }
  | InvalidMapping
  | VersionConflict;

/** Decides about the named values. All others stay as they are. */
export async function changeMapping(
  actor: Actor,
  importId: string,
  input: { version: number; entries: MappingDecision[] },
): Promise<ChangeMappingResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  const stored = await withActingAccount(actor, (client) =>
    selectMapping(client, importId),
  );
  const targets = stored && (await loadTargets(actor, stored));
  if (!targets) return { status: "not_found" };
  if (stored.version !== input.version) {
    return { status: "version_conflict", currentVersion: stored.version };
  }
  const changed = changeDecisions(
    stored.tasks,
    stored.decisions,
    input.entries.map((entry) => ({
      ...entry,
      target: entry.target?.toLowerCase() ?? null,
    })),
    targets,
  );
  if (changed.status === "invalid") return changed;
  return withActingAccount(actor, async (client) => {
    const refused = await lockImport(client, importId, input.version);
    if (refused) return refused;
    // An executed import has no time limit any more.
    const updated = await client.query(
      `UPDATE task_import
          SET mapping = $2, status = 'uploaded', summary = NULL, error_code = NULL,
              expires_at = COALESCE(expires_at, now() + interval '7 days')
        WHERE id = $1 AND status <> 'executing'`,
      [importId, JSON.stringify(changed.decisions)],
    );
    if (!updated.rowCount) return { status: "executing" as const };
    return {
      status: "changed" as const,
      import: await selectImportState(client, importId),
    };
  });
}
