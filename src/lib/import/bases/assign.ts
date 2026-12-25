import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { listBaseFields, listBasePeople } from "@/lib/bases";
import { UUID } from "@/lib/bases/entry";
import { withSharedTransaction } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { EXECUTION_SHOWN_SQL } from "../job";
import {
  lockBaseImport,
  selectBaseImportState,
  type BaseImportState,
} from "./index";
import { selectBaseMapping, type StoredBaseMapping } from "./job";
import {
  changeBaseDecisions,
  newTexts,
  originKey,
  resolveBaseMapping,
  type BaseDecision,
  type BaseMappingEntry,
  type BaseTargets,
  type InvalidBaseMapping,
  type TargetOption,
} from "./mapping";
import type { BaseMappingAction, BaseMappingKind } from "./rules";

/**
 * The mapping of an import, read and set by the actor it belongs to. Setting it ends a preview,
 * complete or being made. Once the execution has begun it stays as it is.
 */

/**
 * What an import may refer to in its base, and what earlier ones from its source made there. Runs in
 * a shared transaction, because it calls other operations.
 */
export async function loadBaseTargets(
  client: PoolClient,
  actor: Actor,
  { baseId, source }: Pick<StoredBaseMapping, "baseId" | "source">,
): Promise<BaseTargets> {
  const tables = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM base_table WHERE base_id = $1 ORDER BY position, id",
    [baseId],
  );
  const options = await client.query<TargetOption & { fieldId: string }>(
    `SELECT id, field_id AS "fieldId", name, active FROM base_field_option
      WHERE base_id = $1 ORDER BY position, id`,
    [baseId],
  );
  const optionsOf = new Map<string, TargetOption[]>();
  for (const { fieldId, ...option } of options.rows) {
    const all = optionsOf.get(fieldId) ?? [];
    all.push(option);
    optionsOf.set(fieldId, all);
  }
  const origins = await client.query<{
    kind: "table" | "field" | "option";
    table: string;
    field: string;
    source: string;
    id: string;
  }>(
    `SELECT kind, origin_table AS "table", origin_field AS field, origin_id AS source,
            COALESCE(table_id, field_id, option_id) AS id
       FROM base_import_origin WHERE base_id = $1 AND source = $2 AND kind IN ('table', 'field', 'option')`,
    [baseId, source],
  );
  const targets: BaseTargets = {
    tables: [],
    persons: (await listBasePeople(actor, baseId, [])).map(({ id, name }) => ({
      id,
      name,
    })),
    origins: new Map(
      origins.rows.map((one) => [
        originKey(one.kind, one.table, one.field, one.source),
        one.id,
      ]),
    ),
  };
  for (const { id, name } of tables.rows) {
    const fields = await listBaseFields(actor, baseId, id, {
      limit: ALL,
      after: null,
    });
    targets.tables.push({
      id,
      name,
      fields: (fields?.items ?? []).map((field) => ({
        id: field.id,
        name: field.name,
        type: field.type,
        required: field.required,
        hasDefault: field.defaultValue !== null,
        format: field.format,
        formula: field.formula?.stored ?? null,
        link: field.link && {
          multiple: field.link.multiple,
          tableId: field.link.target?.tableId ?? null,
          otherSideId: field.link.target?.fieldId ?? null,
        },
        lookup: field.lookup,
        options: optionsOf.get(field.id) ?? [],
      })),
    });
  }
  return targets;
}
const ALL = 100_000;

export type BaseMappingItem = BaseMappingEntry & {
  /** What a new table or field is called and how it is described, null for everything else. */
  newName: string | null;
  newDescription: string | null;
};
export type BaseMappingPage =
  | {
      status: "ok";
      items: BaseMappingItem[];
      /** Number of entries up to here, null on the last page. */
      next: number | null;
      /** Of the import. */
      version: number;
    }
  /** Nothing is known to be mapped before it was read. */
  | { status: "not_found" | "not_read" };

/** Every table, field, option and person of the source with its counterpart. */
export async function listBaseMapping(
  actor: Actor,
  importId: string,
  input: {
    limit: number;
    after: number | null;
    kind?: BaseMappingKind;
    action?: BaseMappingAction;
    /** Id of a table in the source: only what belongs to it. */
    table?: string;
  },
): Promise<BaseMappingPage> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withSharedTransaction<BaseMappingPage>(actor, async (client) => {
    const stored = await selectBaseMapping(client, importId);
    if (!stored) return { status: await absence(client, importId) };
    const { structure, decisions, version } = stored;
    const plan = resolveBaseMapping(
      structure,
      decisions,
      await loadBaseTargets(client, actor, stored),
    );
    const entries = plan.entries.filter(
      ({ kind, action, table, source }) =>
        (!input.kind || kind === input.kind) &&
        (!input.action || action === input.action) &&
        (input.table === undefined ||
          (kind === "table" ? source : table) === input.table),
    );
    const start = input.after ?? 0;
    const end = start + input.limit;
    return {
      status: "ok",
      items: entries.slice(start, end).map((entry) => {
        const table = plan.tables.get(
          (entry.kind === "table" ? entry.source : entry.table) ?? "",
        );
        const field =
          entry.kind === "field" ? table!.fields.get(entry.source)! : null;
        const made =
          entry.action !== "new" || entry.kind === "option"
            ? null
            : field
              ? newTexts(field.source, field.formula)
              : newTexts(table!.source);
        return {
          ...entry,
          newName: made?.name ?? null,
          newDescription: made?.description ?? null,
        };
      }),
      next: end < entries.length ? end : null,
      version,
    };
  });
}

/** Why there is no mapping. */
async function absence(
  client: PoolClient,
  importId: string,
): Promise<"not_found" | "not_read"> {
  const { rowCount } = await client.query(
    "SELECT 1 FROM base_import WHERE id = $1",
    [importId],
  );
  return rowCount ? "not_read" : "not_found";
}

/** Why the import takes no mapping and no preview any more, or not yet. Null when it does. */
export async function selectBaseClosed(
  client: PoolClient,
  importId: string,
): Promise<"not_read" | "closed" | null> {
  const { rows } = await client.query<{ closed: "not_read" | "closed" | null }>(
    `SELECT CASE WHEN i.entry_count IS NULL THEN 'not_read'
                 WHEN ${EXECUTION_SHOWN_SQL} THEN 'closed' END AS closed
       FROM base_import i WHERE i.id = $1`,
    [importId],
  );
  return rows[0]!.closed;
}

export type ChangeBaseMappingResult =
  | { status: "changed"; import: BaseImportState }
  | { status: "not_found" | "not_read" | "closed" }
  | InvalidBaseMapping
  | VersionConflict;

/** Decides about the named objects. All others stay as they are. */
export async function changeBaseMapping(
  actor: Actor,
  importId: string,
  input: { version: number; entries: BaseDecision[] },
): Promise<ChangeBaseMappingResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withSharedTransaction<ChangeBaseMappingResult>(
    actor,
    async (client) => {
      const refused = await lockBaseImport(client, importId, input.version);
      if (refused) return refused;
      const closed = await selectBaseClosed(client, importId);
      if (closed) return { status: closed };
      const stored = (await selectBaseMapping(client, importId))!;
      const changed = changeBaseDecisions(
        stored.structure,
        stored.decisions,
        input.entries.map((entry) => ({
          ...entry,
          target: entry.target?.toLowerCase() ?? null,
        })),
        await loadBaseTargets(client, actor, stored),
      );
      if (changed.status === "invalid") return changed;
      await client.query(
        `UPDATE base_import SET mapping = $2, status = 'read', summary = NULL, objects = NULL,
              error_code = NULL, error = NULL
        WHERE id = $1`,
        [importId, JSON.stringify(changed.decisions)],
      );
      return {
        status: "changed",
        import: await selectBaseImportState(client, importId),
      };
    },
  );
}
