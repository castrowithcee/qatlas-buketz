import type { MappedId, MappedValue } from "./compare";
import type { ComparedBaseItem } from "./comparison";
import type {
  BaseDecision,
  BaseMappingEntry,
  FieldPlan,
  TablePlan,
} from "./mapping";
import type { BaseProblemCode } from "./rules";

/** What the execution makes of a preview. Without database access. */

/**
 * A table, field, option or person as the preview has settled it, in app.base_import.objects. One that
 * is new becomes existing with its target once it is added.
 */
export type ExecutionObject = BaseDecision & {
  /**
   * added: by this import, and not all of its settings yet. done: it has them, as far as they could be
   * set. refused: it could not be added, so whatever belongs to it stays out.
   */
  state?: "added" | "done" | "refused";
};
export const toObject = ({
  kind,
  table,
  field,
  source,
  action,
  target,
  type,
}: BaseMappingEntry): ExecutionObject => ({
  kind,
  table,
  field,
  source,
  action,
  target,
  type,
});

/** Why an entry or a part of it was not written. */
export type BaseProblem = {
  code: BaseProblemCode;
  /** Id of the field in the source, null for the whole entry. */
  field: string | null;
  message: string | null;
  /** Ids in the source of the linked entries that cause it. */
  references: string[];
};
export const problem = (
  code: BaseProblemCode,
  field: string | null = null,
  rest: Partial<Pick<BaseProblem, "message" | "references">> = {},
): BaseProblem => ({ code, field, message: null, references: [], ...rest });

/**
 * The moves that bring the added fields of a table into the order given. The first field of the table
 * stays in front, and what was there before the import stays before the added ones.
 */
export function fieldMoves(
  current: readonly string[],
  added: readonly string[],
): { id: string; after: string }[] {
  const moved = new Set(added);
  const order = [...current];
  const first = order.findIndex((id, index) => index > 0 && moved.has(id));
  if (first < 0) return [];
  let after = order[first - 1]!;
  const moves: { id: string; after: string }[] = [];
  for (const id of added) {
    const at = order.indexOf(id);
    if (at <= 0) continue;
    if (order[at - 1] !== after) {
      order.splice(at, 1);
      order.splice(order.indexOf(after) + 1, 0, id);
      moves.push({ id, after });
    }
    after = id;
  }
  return moves;
}

type Values = Record<string, unknown>;

/** The value without options and files that could not be added, and whether there were any. */
function known(value: MappedValue): { value: unknown; isWhole: boolean } {
  if (Array.isArray(value)) {
    const ids = value.filter((id) => typeof id === "string");
    return {
      value: ids.length > 0 ? ids : null,
      isWhole: ids.length === value.length,
    };
  }
  const isComing = typeof value === "object" && value !== null;
  return { value: isComing ? null : value, isWhole: !isComing };
}

function put(
  values: Values,
  problems: BaseProblem[],
  field: FieldPlan,
  mapped: MappedValue,
): void {
  const { value, isWhole } = known(mapped);
  if (!isWhole || (!field.target && value !== null)) {
    problems.push(
      field.target && field.type === "file"
        ? missingFiles(field.source.id, mapped as MappedId[])
        : problem("not_created", field.source.id),
    );
  }
  if (field.target && (isWhole || value !== null)) {
    values[field.target.id] = value;
  }
}

/** Files of the archive that did not become one of the base. */
export const missingFiles = (field: string | null, files: MappedId[]) =>
  problem("missing_file", field, {
    references: files.flatMap((id) =>
      typeof id === "string" ? [] : id.originId,
    ),
  });

const isEmptyList = (value: MappedValue) =>
  Array.isArray(value) && value.length === 0;

/**
 * What a new entry starts with. Its links follow when the entries at both ends are there, and the files
 * attached to it before them.
 */
export function newEntry(
  { fields, target }: TablePlan,
  { values: mapped, description, attachments }: ComparedBaseItem,
): {
  values: Values;
  description?: string;
  hasAttachments: boolean;
  hasLinks: boolean;
  problems: BaseProblem[];
} {
  // Every value that the source leaves empty stays so, whatever the default.
  const values: Values = Object.fromEntries(
    (target?.fields ?? [])
      .filter(({ hasDefault }) => hasDefault)
      .map(({ id }) => [id, null]),
  );
  const problems: BaseProblem[] = [];
  let hasLinks = false;
  for (const [id, value] of mapped) {
    const field = fields.get(id)!;
    if (field.type === "file" && isEmptyList(value)) continue;
    if (field.type !== "link") put(values, problems, field, value);
    else if (!isEmptyList(value)) {
      if (field.target) hasLinks = true;
      else problems.push(problem("not_created", id));
    }
  }
  const hasAttachments = Boolean(attachments?.length);
  return { values, description, hasAttachments, hasLinks, problems };
}

export const idsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : []).filter((id) => typeof id === "string");

/**
 * What an entry that is overwritten gets first: its new values, and without the links that the source
 * does not have. Only when all have lost theirs, others can take what goes to one entry alone.
 */
export function changedEntry(
  { fields }: TablePlan,
  { changes, values: mapped }: Pick<ComparedBaseItem, "changes" | "values">,
): ReturnType<typeof newEntry> {
  const values: Values = {};
  const problems: BaseProblem[] = [];
  let description: string | undefined;
  let hasAttachments = false;
  let hasLinks = false;
  for (const { field: id, oldValue, newValue } of changes) {
    if (id === null) {
      if (Array.isArray(newValue)) hasAttachments = true;
      else description = newValue as string;
      continue;
    }
    const field = fields.get(id)!;
    if (field.type === "file") {
      // The change also tells of a file that only has another content.
      put(values, problems, field, mapped.get(id)!);
    } else if (field.type !== "link") {
      put(values, problems, field, newValue);
    } else if (!field.target) {
      problems.push(problem("not_created", id));
    } else {
      const before = idsOf(oldValue);
      const wanted = new Set(newValue as MappedId[]);
      const kept = before.filter((one) => wanted.has(one));
      if (kept.length < before.length) values[field.target.id] = kept;
      if (kept.length < wanted.size) hasLinks = true;
    }
  }
  return { values, description, hasAttachments, hasLinks, problems };
}

/** The lists of links to write, by the id of the field in the base. */
export type LinkLists = Map<string, string[]>;

/**
 * The links that an entry still lacks. One that is overwritten gets the lists of the source, while a
 * new one keeps what others have linked it with meanwhile.
 */
export function linkLists(
  { fields }: TablePlan,
  { values, changes, current }: ComparedBaseItem,
  isOverwritten: boolean,
): { lists: LinkLists; problems: BaseProblem[] } {
  const lists: LinkLists = new Map();
  const problems: BaseProblem[] = [];
  const changed = new Set(changes.map(({ field }) => field));
  for (const [id, value] of values) {
    const { type, target } = fields.get(id)!;
    if (type !== "link" || !target || (isOverwritten && !changed.has(id))) {
      continue;
    }
    const all = value as MappedId[];
    const absent = all.flatMap((to) =>
      typeof to === "string" ? [] : to.originId,
    );
    if (absent.length > 0) {
      problems.push(problem("missing_link", id, { references: absent }));
    }
    const wanted = idsOf(all);
    const before = idsOf(current?.values[target.id]);
    const others = isOverwritten
      ? []
      : before.filter((one) => !wanted.includes(one));
    if (others.length > 0 && wanted.length > 0 && !target.link!.multiple) {
      problems.push(problem("conflict", id));
      continue;
    }
    const list = [...wanted, ...others];
    if (list.length === before.length && list.every((x, i) => x === before[i]))
      continue;
    lists.set(target.id, list);
  }
  return { lists, problems };
}
