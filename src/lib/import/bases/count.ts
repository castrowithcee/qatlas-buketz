import { isComputed } from "@/lib/fields/value";
import {
  computedValue,
  countExceptions,
  type Difference,
  type Exception,
} from "./compare";
import type { ComparedBaseItem } from "./comparison";
import { isEmpty, valuesOf } from "./format";
import type { BasePlan, TablePlan } from "./mapping";
import type { BaseMappingAction, BaseReconciledOutcome } from "./rules";
import type { StructureGap } from "./structure";
import type { ViewCounts } from "./take-views";

/** What a reconciliation makes of an entry and its comparison. Without database access. */

export type ReconciledBaseEntry = {
  outcome: BaseReconciledOutcome;
  /** Null for one that is missing or skipped. */
  entryId: string | null;
  /** What still differs. */
  changes: Difference[];
  exceptions: Exception[];
};

/** Nothing is lost by these: the source itself lacks the one, and the other came as text. */
const HARMLESS: readonly Exception["reason"][] = [
  "hidden",
  "outside_link",
  // What loses something is listed before it, see compareEntry.
  "more_exceptions",
];

export function reconcileBaseEntry({
  entryId,
  outcome,
  changes,
  exceptions,
}: Pick<
  ComparedBaseItem,
  "entryId" | "outcome" | "changes" | "exceptions"
>): ReconciledBaseEntry {
  const lacks =
    changes.length > 0 ||
    exceptions.some(({ reason }) => !HARMLESS.includes(reason));
  return {
    outcome:
      outcome === "skipped"
        ? "skipped"
        : !entryId
          ? "missing"
          : lacks
            ? "different"
            : "complete",
    entryId,
    changes,
    exceptions,
  };
}

type Both = { source: number; base: number };
type Counted = {
  entries: Both & Record<Exclude<BaseReconciledOutcome, "complete">, number>;
  /** Values that are not empty. */
  values: Both;
  /** One that both ends name counts at each. */
  links: Both;
  /** At each entry that names one, in a field that takes files or attached. */
  files: Both;
  exceptions: number;
  /** Entries of earlier imports from the same source that this one does not name. */
  absentEntries: number;
};
export type ReconciledBaseField = {
  /** Id in the source. */
  field: string;
  name: string;
  action: BaseMappingAction;
  fieldId: string | null;
  /** Entries with a value, of a link field its links and of one with files these. */
  source: number;
  /** Null for a field that Qatlas One fills itself. */
  base: number | null;
};
export type BaseReconciliation = Counted & {
  /** What the import was to add to the base and what is not there. */
  structure: StructureGap[];
  /** The files of an archive themselves, each once, by what the tables and the storage hold. */
  contents: Both & Record<"different" | "missing", number>;
  /** Those of the archive. */
  folders: Both;
  views: ViewCounts;
  /**
   * Of formulas at entries, as far as nothing but the entries decides about them and what they read has come as
   * a whole. Their entry has the exception other_result for each that differs.
   */
  results: Record<"compared" | "different", number>;
  /** In the order of the source. */
  tables: (Counted & {
    /** Id in the source. */
    table: string;
    name: string;
    action: BaseMappingAction;
    tableId: string | null;
    fields: ReconciledBaseField[];
  })[];
};

const nothing = (): Counted => ({
  entries: { source: 0, base: 0, different: 0, missing: 0, skipped: 0 },
  values: { source: 0, base: 0 },
  links: { source: 0, base: 0 },
  files: { source: 0, base: 0 },
  exceptions: 0,
  absentEntries: 0,
});

export const nothingCounted = (
  plan: Pick<BasePlan, "tables">,
): BaseReconciliation => ({
  ...nothing(),
  structure: [],
  contents: { source: 0, base: 0, different: 0, missing: 0 },
  folders: { source: 0, base: 0 },
  views: { source: 0, base: 0, incomplete: 0 },
  results: { compared: 0, different: 0 },
  tables: [...plan.tables.values()].map(({ source, entry, fields }) => ({
    table: source.id,
    name: source.name,
    action: entry.action,
    tableId: entry.target,
    ...nothing(),
    fields: [...fields.values()].map(({ source: field, entry, type }) => ({
      field: field.id,
      name: field.name,
      action: entry.action,
      fieldId: entry.target,
      source: 0,
      base: entry.action !== "skip" && isComputed(type) ? null : 0,
    })),
  })),
});

/**
 * Adds an entry as it was uploaded and as it was read from the base. There only counts what the source
 * says something about, so that both are the same once nothing differs.
 */
export function countBaseEntry(
  total: BaseReconciliation,
  { fields }: Pick<TablePlan, "fields">,
  item: Pick<ComparedBaseItem, "table" | "data" | "current" | "linked">,
  { outcome, exceptions }: Pick<ReconciledBaseEntry, "outcome" | "exceptions">,
): void {
  const { data, current, linked } = item;
  const table = total.tables.find((one) => one.table === item.table)!;
  for (const counted of [total, table]) {
    counted.entries.source += 1;
    if (current) counted.entries.base += 1;
    if (outcome !== "complete") counted.entries[outcome] += 1;
    counted.exceptions += countExceptions(exceptions);
  }
  const named = valuesOf(data);
  for (const field of table.fields) {
    const { source, type, target } = fields.get(field.field)!;
    const raw = named.has(source.id)
      ? named.get(source.id)
      : computedValue(source, data);
    if (raw === undefined) continue;
    const value = (target && current?.values[target.id]) ?? null;
    // What leads out of the file is no link in the base, but its names as text.
    const list = type === "link" ? "links" : type === "file" ? "files" : null;
    const links = linked.get(source.id)?.length ?? 0;
    const isNothing = isEmpty(raw) && links === 0;
    const both = {
      source:
        type === "link"
          ? links
          : isNothing
            ? 0
            : type === "file"
              ? new Set([raw].flat()).size
              : 1,
      base: list
        ? Array.isArray(value)
          ? value.length
          : 0
        : value === null
          ? 0
          : 1,
    };
    field.source += both.source;
    if (field.base === null) continue;
    field.base += both.base;
    for (const counted of [total, table]) {
      const counts = counted[list ?? "values"];
      counts.source += both.source;
      counts.base += both.base;
    }
  }
  for (const { files } of data.attachments ? [total, table] : []) {
    files.source += new Set(data.attachments!.files).size;
    files.base += current?.attachments?.length ?? 0;
  }
}
