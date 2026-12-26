import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  UNAVAILABLE,
  type FieldUse,
  type Formula,
  type FormulaField,
  type FormulaInput,
} from "@/lib/formulas";
import { clientHasPlacePermission } from "@/lib/permissions";
import type { PoolClient } from "pg";
import { UUID } from "./entry";
import { seesTable } from "./fields";
import { calculateForEntries } from "./formula-live";
import { schemaOf, type PlannedField } from "./formula-plan";
import { EntrySources, Pace, readsOf } from "./formula-sources";
import { loadVisible } from "./formula-store";
import { formulaValueKey, type ShownInput } from "./formula-value-key";
import { ownValue } from "./formula-values";

/**
 * What the editor of a formula needs: the fields that a formula of a table can reach, and, only for
 * who may manage the base, the values of an entry to try it with. All as the account sees it.
 */

type Refusal = { status: "not_found" | "forbidden" };

/** How long reading the values may take. */
const READ_MS = 10_000;

async function refusedFor(
  client: PoolClient,
  baseId: string,
  tableId: string,
): Promise<Refusal | null> {
  if (!(await seesTable(client, baseId, tableId))) {
    return { status: "not_found" };
  }
  const may = await clientHasPlacePermission(
    client,
    "base",
    baseId,
    "project.manage",
  );
  return may ? null : { status: "forbidden" };
}

const timeZoneOf = async (client: PoolClient, tableId: string) =>
  (
    await client.query<{ timeZone: string }>(
      `SELECT b.time_zone AS "timeZone" FROM base_table t JOIN base b ON b.id = t.base_id WHERE t.id = $1`,
      [tableId],
    )
  ).rows[0]!.timeZone;

export function getFormulaFields(
  actor: Actor,
  baseId: string,
  tableId: string,
): Promise<{ status: "ok"; fields: FormulaField[] } | { status: "not_found" }> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" as const };
    }
    const fields = await loadVisible(client, tableId.toLowerCase());
    return {
      status: "ok" as const,
      fields: fields.map(
        ({ id, tableId, name, type, format, link, lookup, formula }) => ({
          id,
          tableId,
          name,
          type,
          format,
          link,
          lookup,
          result: formula?.result ?? null,
        }),
      ),
    };
  });
}

/** Where a way over links that starts at the table ends, undefined when it is none. */
function tableBehind(
  fields: ReadonlyMap<string, PlannedField>,
  tableId: string,
  via: string[],
): string | undefined {
  let table = tableId;
  for (const linkId of via) {
    const link = fields.get(linkId);
    const target = link?.tableId === table && link.link?.target;
    if (!target) return undefined;
    table = target.tableId;
  }
  return table;
}

export function readFormulaValues(
  actor: Actor,
  baseId: string,
  tableId: string,
  entryId: string,
  uses: Pick<FieldUse, "fieldId" | "via">[],
): Promise<
  | { status: "ok"; timeZone: string; values: [string, ShownInput][] }
  | Refusal
  | { status: "no_entry" }
> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusedFor(client, baseId, tableId);
    if (refused) return refused;
    const table = tableId.toLowerCase();
    const id = entryId.toLowerCase();
    const found =
      UUID.test(id) &&
      (
        await client.query(
          "SELECT 1 FROM base_entry WHERE table_id = $1 AND id = $2",
          [table, id],
        )
      ).rows.length > 0;
    if (!found) return { status: "no_entry" as const };
    const fields = await loadVisible(client, table);
    // Fills in the types of the formulas, which reading them needs.
    schemaOf(fields);
    const byId = new Map(fields.map((field) => [field.id, field]));
    // Nothing from elsewhere reaches the database: each way has to lead from this table to the field.
    const known = uses.filter(({ fieldId, via }) => {
      const at = tableBehind(byId, table, via);
      return at !== undefined && byId.get(fieldId)?.tableId === at;
    });
    const isLive = (fieldId: string) => {
      const field = byId.get(fieldId)!;
      return field.type === "formula" && !field.formula?.stored;
    };
    // Formulas that nothing keeps are only read at the entry itself.
    const live = known
      .filter(({ fieldId, via }) => via.length === 0 && isLive(fieldId))
      .map(({ fieldId }) => fieldId);
    const stored = known.filter(({ fieldId }) => !isLive(fieldId));

    const sources = new EntrySources(
      readsOf(client),
      fields,
      new Pace(performance.now() + READ_MS),
    );
    await sources.load(
      table,
      [{ id: "", type: null, formula: { uses: stored } as Formula }],
      { ids: [id] },
    );
    const values = new Map<string, ShownInput>();
    const put = (entry: string, fieldId: string, value: FormulaInput) => {
      if (value === UNAVAILABLE) return;
      if (Array.isArray(value) && value.includes(UNAVAILABLE)) return;
      values.set(formulaValueKey(entry, fieldId), value as ShownInput);
    };
    for (const { fieldId, via } of stored) {
      let entries = [id];
      for (const linkId of via) {
        const next = new Set<string>();
        for (const entry of entries) {
          const linked = sources.read(entry, linkId);
          put(entry, linkId, linked);
          if (!Array.isArray(linked)) continue;
          for (const one of linked) next.add((one as { id: string }).id);
        }
        entries = [...next];
      }
      for (const entry of entries) {
        put(entry, fieldId, sources.read(entry, fieldId));
      }
    }
    if (live.length > 0) {
      const result = (
        await calculateForEntries(client, table, live, [id], {
          now: new Date(),
          reachable: new Map(),
        })
      ).get(id);
      for (const fieldId of live) {
        if (!result || result.unavailable?.includes(fieldId)) continue;
        const problem = result.errors?.[fieldId];
        put(
          id,
          fieldId,
          problem
            ? { error: problem.message }
            : ownValue(byId.get(fieldId)!, result.values[fieldId], {
                options: {},
                accounts: {},
              }),
        );
      }
    }
    return {
      status: "ok" as const,
      timeZone: await timeZoneOf(client, table),
      values: [...values],
    };
  });
}
