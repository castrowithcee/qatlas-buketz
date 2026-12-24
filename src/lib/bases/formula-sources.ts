import { setImmediate } from "node:timers/promises";
import { Decimal } from "decimal.js";
import type { PoolClient } from "pg";
import { hasOptions } from "@/lib/fields/value";
import { UNAVAILABLE, type FormulaInput } from "@/lib/formulas";
import type { CheckedFilter } from "./entry-filter";
import type { PlannedField } from "./formula-plan";
import {
  calculateEntries,
  ownValue,
  SLICE_MS,
  type FormulaSources,
  type LoadedFormula,
} from "./formula-values";

/**
 * What formulas read, from the database: of kept ones as app.base_formula_sources puts it together, of all
 * others every value on their way over links, as the account that reads sees it.
 */

/** The database answers in any order. Sorts by what comes first in ids, as the time may not suffice for all. */
function inOrderOf(ids: string[]) {
  const places = new Map(ids.map((id, at) => [id, at]));
  return (a: string, b: string) => (places.get(a) ?? 0) - (places.get(b) ?? 0);
}

/** The entries of each table in the order of the ids. */
export const selectSources = async (
  client: PoolClient,
  entryIds: string[],
  held: boolean,
): Promise<FormulaSources[]> => {
  const { rows } = await client.query<{ sources: FormulaSources }>(
    "SELECT s.sources FROM app.base_formula_sources($1::uuid[], $2) s (sources)",
    [entryIds, held],
  );
  const compare = inOrderOf(entryIds);
  return rows.map(({ sources }) => ({
    ...sources,
    entries: sources.entries.toSorted((a, b) => compare(a.id, b.id)),
  }));
};

/** What is asked for takes more time or memory than one call may. */
export class TooSlow extends Error {}

/** Gives other requests of the process their turn during long work, and ends that in time. */
export class Pace {
  private slice = performance.now();

  /** As performance.now tells it. */
  constructor(readonly until: number) {}

  /** Asked for every entry, so that only what is due waits. */
  isDue = () => performance.now() - this.slice > SLICE_MS;

  async rest() {
    if (performance.now() >= this.until) throw new TooSlow();
    await setImmediate();
    this.slice = performance.now();
  }
}

/** All entries that a filter finds, or these. */
export type Roots = { filter: CheckedFilter } | { ids: string[] };

/** Of what one question to the database brings, so that a table of long texts does not fill the memory. */
const MAX_BYTES = 100_000_000;
/** Entries that wait for their kept results, per question to the database. */
const FRESH_PART = 1000;

type Linked = { ids: string[]; hidden: boolean };
type Need = { tableId: string; via: string[]; fieldIds: Set<string> };

// Much faster than an array of the driver for a whole table.
const uuids = (ids: string[]) => `{${ids.join()}}`;

function mapOf<Value>(maps: Map<string, Map<string, Value>>, key: string) {
  const found = maps.get(key) ?? new Map<string, Value>();
  maps.set(key, found);
  return found;
}

export class EntrySources {
  /** By field and entry, as the database has it. Without what is empty. */
  private readonly values = new Map<string, Map<string, unknown>>();
  /** Why a kept formula has no value, the same way. */
  private readonly problems = new Map<string, Map<string, string>>();
  /** By field, the entries whose value is still to be converted or calculated from one that is. */
  private readonly pending = new Map<string, Set<string>>();
  private readonly links = new Map<string, Map<string, Linked>>();
  /** Of links and lookups, which can be long lists that many entries read. */
  private readonly known = new Map<string, Map<string, FormulaInput>>();
  private readonly byId: ReadonlyMap<string, PlannedField>;
  /** The field that names the entries of each table. */
  private readonly naming = new Map<string, PlannedField>();
  /** Of tasks, projects and pages. */
  private readonly names = new Map<string, string | null>();
  private named: Pick<FormulaSources, "options" | "accounts"> = {
    options: {},
    accounts: {},
  };

  /** fields are those of all tables that the formulas can reach, as the account sees them. */
  constructor(
    private readonly client: PoolClient,
    fields: PlannedField[],
    private readonly pace: Pace,
  ) {
    this.byId = new Map(fields.map((field) => [field.id, field]));
    for (const field of fields) {
      if (!this.naming.has(field.tableId))
        this.naming.set(field.tableId, field);
    }
  }

  /** Loads all that the formulas read of the entries, whose ids it returns, given ones in their order. */
  async load(
    tableId: string,
    formulas: LoadedFormula[],
    roots: Roots,
  ): Promise<string[]> {
    const reached = new Map<string, string[]>();
    for (const need of this.needsOf(tableId, formulas)) {
      const { via } = need;
      let entries = roots;
      if (via.length > 0) {
        const from = reached.get(via.slice(0, -1).join())!;
        entries = { ids: await this.targetsOf(via.at(-1)!, from) };
      }
      reached.set(via.join(), await this.loadEntries(need, entries));
    }
    await this.loadNames();
    const ids = reached.get("")!;
    return "ids" in roots ? ids.sort(inOrderOf(roots.ids)) : ids;
  }

  /** What is read at the end of each way over links, the shortest one first. */
  private needsOf(tableId: string, formulas: LoadedFormula[]): Need[] {
    const calculated = new Set(formulas.map(({ id }) => id));
    const needs = new Map<string, Need>([
      ["", { tableId, via: [], fieldIds: new Set() }],
    ]);
    const add = (via: string[], fieldId: string) => {
      const field = this.byId.get(fieldId);
      const key = via.join();
      if (!field || calculated.has(fieldId)) return;
      if (needs.get(key)?.fieldIds.has(fieldId)) return;
      const need = needs.get(key) ?? {
        tableId: field.tableId,
        via,
        fieldIds: new Set(),
      };
      needs.set(key, need);
      need.fieldIds.add(fieldId);
      if (via.length > 0) add(via.slice(0, -1), via.at(-1)!);
      if (field.type === "link" && field.link?.target) {
        // It can stand for the names of what it leads to.
        const naming = this.naming.get(field.link.target.tableId);
        if (naming) add([...via, field.id], naming.id);
      }
      if (field.type === "lookup" && field.lookup) {
        const { linkFieldId, target } = field.lookup;
        add(via, linkFieldId);
        if (target) add([...via, linkFieldId], target.fieldId);
      }
    };
    for (const loaded of formulas) {
      if (!("formula" in loaded)) continue;
      for (const { via, fieldId } of loaded.formula.uses) add(via, fieldId);
    }
    return [...needs.values()].sort((a, b) => a.via.length - b.via.length);
  }

  private async targetsOf(linkId: string, from: string[]): Promise<string[]> {
    const links = this.links.get(linkId);
    const targets = new Set<string>();
    if (!links) return [];
    for (const id of from) {
      if (this.pace.isDue()) await this.pace.rest();
      for (const target of links.get(id)?.ids ?? []) targets.add(target);
    }
    return [...targets];
  }

  private async loadEntries(
    { tableId, fieldIds }: Need,
    entries: Roots,
  ): Promise<string[]> {
    if ("ids" in entries && entries.ids.length === 0) return [];
    const fields = [...fieldIds].map((id) => this.byId.get(id)!);
    const own = fields.filter(
      ({ type }) => type !== "link" && type !== "lookup",
    );
    const ids = await this.loadValues(tableId, own, entries);
    const isWhole = "filter" in entries && isEmptyFilter(entries.filter);
    for (const field of fields) {
      if (field.type === "link" && !isHiddenLink(field)) {
        await this.loadLinks(field, isWhole ? null : ids);
      }
    }
    return ids;
  }

  private async loadValues(
    tableId: string,
    fields: PlannedField[],
    entries: Roots,
  ): Promise<string[]> {
    const { rows } = await this.client.query<{
      id: string | null;
      waits: boolean;
      errors: Record<string, { message: string }> | null;
      values: unknown[];
      pending: string[] | null;
    }>(
      `SELECT id, waits, errors, "values", pending FROM app.base_formula_values($1, $2::uuid[], $3::uuid[], $4::jsonb, $5)`,
      [
        tableId,
        uuids(fields.map(({ id }) => id)),
        "ids" in entries ? uuids(entries.ids) : null,
        JSON.stringify("ids" in entries ? {} : entries),
        MAX_BYTES,
      ],
    );
    const maps = fields.map(({ id }) => mapOf(this.values, id));
    const isTime = fields.map(
      ({ type }) => type === "created_at" || type === "updated_at",
    );
    const kept = fields.filter(({ type }) => type === "formula");
    const waiting: string[] = [];
    const ids: string[] = [];
    for (const { id, waits, errors, values, pending } of rows) {
      if (this.pace.isDue()) await this.pace.rest();
      if (id === null) throw new TooSlow();
      ids.push(id);
      for (const fieldId of pending ?? []) this.setPending(fieldId, id);
      values.forEach((value, at) => {
        if (value === null) return;
        maps[at]!.set(
          id,
          isTime[at] ? new Date(value as string).toISOString() : value,
        );
      });
      if (kept.length === 0) continue;
      if (waits) waiting.push(id);
      else this.setProblems(id, kept, errors);
    }
    for (let at = 0; at < waiting.length; at += FRESH_PART) {
      await this.calculateWaiting(waiting.slice(at, at + FRESH_PART), kept);
    }
    return ids;
  }

  private setPending(fieldId: string, entryId: string) {
    const entries = this.pending.get(fieldId) ?? new Set<string>();
    this.pending.set(fieldId, entries.add(entryId));
  }

  private setProblems(
    entryId: string,
    kept: PlannedField[],
    errors: Record<string, { message: string }> | null,
  ) {
    for (const { id } of kept) {
      const problem = errors?.[id];
      if (problem) mapOf(this.problems, id).set(entryId, problem.message);
    }
  }

  /** The kept results of entries that wait for the worker, as they will be. */
  private async calculateWaiting(ids: string[], kept: PlannedField[]) {
    for (const { id: fieldId } of kept) {
      for (const id of ids) this.values.get(fieldId)?.delete(id);
    }
    for (const sources of await selectSources(this.client, ids, false)) {
      const results = await calculateEntries(sources, this.pace.until);
      if (results.length < sources.entries.length) throw new TooSlow();
      for (const { id, values, errors, unavailable = [] } of results) {
        this.setProblems(id, kept, errors);
        for (const fieldId of unavailable) this.setPending(fieldId, id);
        for (const { id: fieldId } of kept) {
          const value = values[fieldId];
          if (value !== undefined) mapOf(this.values, fieldId).set(id, value);
        }
      }
    }
    if (this.pace.isDue()) await this.pace.rest();
  }

  private async loadLinks({ id, tableId }: PlannedField, ids: string[] | null) {
    const { rows } = await this.client.query<{
      entryId: string;
      targets: string[];
      names: (string | null)[] | null;
      hidden: number;
    }>(
      `SELECT entry_id AS "entryId", targets, names, hidden FROM app.base_formula_links($1, $2, $3::uuid[])`,
      [tableId, id, ids && uuids(ids)],
    );
    const links = mapOf(this.links, id);
    for (const { entryId, targets, names, hidden } of rows) {
      if (this.pace.isDue()) await this.pace.rest();
      links.set(entryId, { ids: targets, hidden: hidden > 0 });
      names?.forEach((name, at) => this.names.set(targets[at]!, name));
    }
  }

  /** Of the options and accounts that the values name. */
  private async loadNames() {
    const accountIds = new Set<string>();
    const choosing: string[] = [];
    for (const [fieldId, values] of this.values) {
      const { type } = this.byId.get(fieldId)!;
      if (hasOptions(type)) choosing.push(fieldId);
      if (!["person", "created_by", "updated_by"].includes(type)) continue;
      for (const value of values.values()) accountIds.add(String(value));
    }
    const namesOf = async (text: string, ids: string[]) => {
      const { rows } =
        ids.length > 0
          ? await this.client.query<{ id: string; name: string }>(text, [ids])
          : { rows: [] };
      return Object.fromEntries(rows.map(({ id, name }) => [id, name]));
    };
    this.named = {
      options: await namesOf(
        "SELECT id, name FROM base_field_option WHERE field_id = ANY ($1::uuid[])",
        choosing,
      ),
      accounts: await namesOf(
        "SELECT id, name FROM auth_user WHERE id = ANY ($1::uuid[])",
        [...accountIds],
      ),
    };
  }

  /** The value of a field of a loaded entry, as formulas read it. */
  readonly read = (entryId: string, fieldId: string): FormulaInput => {
    const field = this.byId.get(fieldId);
    if (!field) return UNAVAILABLE;
    if (field.type !== "link" && field.type !== "lookup") {
      return this.ownOf(field, entryId);
    }
    const known = mapOf(this.known, fieldId);
    let value = known.get(entryId);
    if (value === undefined) {
      value =
        field.type === "link"
          ? this.linksOf(field, entryId)
          : this.lookupOf(field, entryId);
      known.set(entryId, value);
    }
    return value;
  };

  private ownOf(field: PlannedField, entryId: string): FormulaInput {
    if (field.type === "formula" && !field.formula?.stored) return UNAVAILABLE;
    if (this.pending.get(field.id)?.has(entryId)) return UNAVAILABLE;
    const problem = this.problems.get(field.id)?.get(entryId);
    return problem === undefined
      ? ownValue(field, this.values.get(field.id)?.get(entryId), this.named)
      : { error: problem };
  }

  /** Null when some of it is hidden. */
  private targetsIn(field: PlannedField | undefined, entryId: string) {
    if (!field || isHiddenLink(field)) return null;
    const linked = this.links.get(field.id)?.get(entryId);
    if (!linked) return [];
    return linked.hidden ? null : linked.ids;
  }

  private linksOf(field: PlannedField, entryId: string): FormulaInput {
    const ids = this.targetsIn(field, entryId);
    if (!ids) return UNAVAILABLE;
    const naming =
      field.link?.target && this.naming.get(field.link.target.tableId);
    return ids.map((id) => ({
      id,
      name: naming ? this.nameOf(naming, id) : (this.names.get(id) ?? null),
    }));
  }

  /** What an entry is called, see toEntry. */
  private nameOf(naming: PlannedField, entryId: string): string | null {
    const value = this.values.get(naming.id)?.get(entryId) ?? null;
    if (value === null) return null;
    return naming.type === "single_select"
      ? (this.named.options[String(value)] ?? null)
      : String(value);
  }

  /** The same that app.base_linked_values_sql makes of it, but always of all values. */
  private lookupOf({ lookup }: PlannedField, entryId: string): FormulaInput {
    const ids =
      lookup && this.targetsIn(this.byId.get(lookup.linkFieldId), entryId);
    if (!ids || !lookup?.aggregation) return UNAVAILABLE;
    if (lookup.aggregation === "count") return ids.length;
    const target = lookup.target && this.byId.get(lookup.target.fieldId);
    const pending = target && this.pending.get(target.id);
    if (!target || (pending && ids.some((id) => pending.has(id)))) {
      return UNAVAILABLE;
    }
    if (lookup.aggregation === "list") {
      return ids
        .filter((id) => !this.problems.get(target.id)?.has(id))
        .flatMap((id) => this.ownOf(target, id));
    }
    const all = this.values.get(target.id);
    const values = ids.flatMap((id) => all?.get(id) ?? []);
    return ownValue(target, reduce(lookup.aggregation, values), this.named);
  }
}

const isEmptyFilter = (filter: CheckedFilter) =>
  (Array.isArray(filter) ? filter : filter.conditions).length === 0;

/** Whether the account does not see what the link leads to, or that is gone. */
const isHiddenLink = ({ link }: PlannedField) =>
  !link || (link.kind === "entry" && !link.target);

const Exact = Decimal.clone({ precision: 60 });

/** Of numbers, or of days or times as text. */
function reduce(
  aggregation: "sum" | "average" | "min" | "max",
  values: unknown[],
): unknown {
  if (values.length === 0) return null;
  if (aggregation === "sum" || aggregation === "average") {
    const sum = (values as number[]).reduce(
      (total, value) => total.plus(value),
      new Exact(0),
    );
    return aggregation === "sum"
      ? sum.toNumber()
      : sum.div(values.length).toDecimalPlaces(10).toNumber();
  }
  const isBefore = (a: unknown, b: unknown) => (a as number) < (b as number);
  return values.reduce((best, value) =>
    isBefore(value, best) === (aggregation === "min") ? value : best,
  );
}
