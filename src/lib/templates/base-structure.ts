import { ME } from "@/app/_ui/display-options";
import { comparedAs, isMoment, type ComparedAs } from "@/lib/bases/entry";
import { filterConditions, isFilterGroup } from "@/lib/bases/entry-filter";
import {
  entryField,
  type BaseViewOptions,
  type IgnoredBasePart,
} from "@/lib/bases/view-options";
import type { BaseField } from "@/lib/bases/fields";
import type { PartBaseField, PartBaseRule, PartBaseTable } from "./parts";
import { idsIn } from "./shared";

/**
 * What becomes of the fields, views and rules of a base in a template and in what is made of it. Without database access.
 */

/** Everything in the value that has another id now, in formulas and as a key as well. */
export const withIds = <T>(value: T, ids: ReadonlyMap<string, string>): T =>
  JSON.parse(
    JSON.stringify(value).replace(
      /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi,
      (id) => ids.get(id.toLowerCase()) ?? id,
    ),
  ) as T;

export const namesAny = (value: unknown, ids: ReadonlySet<string>): boolean =>
  !idsIn(value).isDisjointFrom(ids);

/** The fields that a lookup or a formula is calculated from, of other tables too. Empty for every other field. */
export const readsOf = ({ lookup, formula }: PartBaseField): Set<string> =>
  idsIn([lookup, formula]);

/** The same field for a text. A default was for its former type. */
export const asText = ({
  id,
  name,
  description,
}: PartBaseField): PartBaseField => ({
  ...{ id, name, description, type: "text" },
  ...{ required: false, defaultValue: null },
});

/** What a field that did not come as it was is told as. */
export const omittedField = (
  table: { name: string },
  field: { name: string },
) => ({ kind: "field_as_text", name: `${table.name}: ${field.name}` }) as const;
export const omittedView = (table: { name: string }, view: { name: string }) =>
  ({ kind: "view", name: `${table.name}: ${view.name}` }) as const;

/** All fields that cannot stay when these cannot, because they read one of them. */
export function withReaders(
  tables: readonly Pick<PartBaseTable, "fields">[],
  gone: Iterable<string>,
): Set<string> {
  const all = new Set(gone);
  const fields = tables.flatMap((table) => table.fields);
  for (let before = -1; before !== all.size;) {
    before = all.size;
    for (const field of fields) {
      if (!readsOf(field).isDisjointFrom(all)) all.add(field.id);
    }
  }
  return all;
}

/** What the values of the fields are compared as, by the id of the field. */
export type ComparedFields = ReadonlyMap<string, ComparedAs | null>;
export const comparedFields = (fields: readonly BaseField[]): ComparedFields =>
  new Map(fields.map((field) => [field.id, comparedAs(entryField(field))]));

const isPerson = (as: ComparedAs) =>
  ["person", "created_by", "updated_by"].includes(as.type);
const isDay = (as: ComparedAs) => as.type === "date" || isMoment(as.type);

/**
 * The options of a view without the people and days in its filter, and without the entries of the base itself that do not
 * come along. "ich" and the empty value are none. Null when nothing else is left of a condition: the view would show
 * more than it did.
 */
export function viewWithoutFixed(
  options: BaseViewOptions,
  fields: ComparedFields,
  /** The link fields that lead to tables of the base. */
  inside: ReadonlySet<string>,
  /** The entries that come along. */
  taken: Pick<ReadonlySet<string>, "has">,
): BaseViewOptions | null {
  const stays = (fieldId: string, value: unknown) => {
    const as = fields.get(fieldId);
    if (!as || value === null) return true;
    if (isPerson(as)) return value === ME;
    return !isDay(as) && (!inside.has(fieldId) || taken.has(String(value)));
  };
  const kept = <C extends { fieldId: string; values: unknown[] }>(
    one: C,
  ): C => ({
    ...one,
    values: one.values.filter((value) => stays(one.fieldId, value)),
  });
  const filter = {
    ...options.filter,
    conditions: options.filter.conditions.map((part) =>
      isFilterGroup(part)
        ? { ...part, conditions: part.conditions.map(kept) }
        : kept(part),
    ),
  };
  const before = filterConditions(options.filter);
  // One value less to leave out shows more as well.
  const showsMore = filterConditions(filter).some(
    ({ comparison, values }, i) =>
      values.length === 0 ||
      (comparison === "ne" && values.length < before[i]!.values.length),
  );
  return showsMore ? null : { ...options, filter };
}

/** What decides which entries a view shows and how they stand. */
const DECIDING: readonly IgnoredBasePart["key"][] = [
  ...(["filter", "sort", "group", "chartValue", "secondGroup"] as const),
];
/** Whether a view that lacks this is no longer the same. Without a column or a width it still is. */
export const isDeciding = ({ key }: Pick<IgnoredBasePart, "key">) =>
  DECIDING.includes(key);

/** Whether the view needs one of the fields to show what it did. */
export const dependsOn = (
  { filter, sort, group, chart }: BaseViewOptions,
  fields: ReadonlySet<string>,
) => namesAny([filter, sort, group, chart], fields);

/** Which people or days a rule names, it is for them alone. Webhooks stay with the original. */
export function isFixedBaseRule(
  { trigger, action }: { trigger: PartBaseRule["trigger"]; action: object },
  fields: ComparedFields,
): boolean {
  const isFixed = (fieldId: string, value: unknown) => {
    const as = fields.get(fieldId);
    return value != null && !!as && (isPerson(as) || isDay(as));
  };
  if ("value" in trigger && isFixed(trigger.fieldId, trigger.value)) {
    return true;
  }
  const does = action as PartBaseRule["action"];
  switch (does.type) {
    case "set_field":
      return isFixed(does.fieldId, does.value);
    case "notify":
      return "accountId" in does;
    // Null for a project that the actor does not see.
    case "create_task":
      return (does.projectId as string | null) === null;
    case "call_webhook":
      return true;
  }
}
