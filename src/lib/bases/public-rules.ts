import { ME } from "@/app/_ui/display-options";
import type { BaseFieldType } from "@/lib/fields/value";
import { comparedAs } from "./entry";
import { filterConditions } from "./entry-filter";
import type { BaseField } from "./fields";
import { isPublicPresentation, type PublicPresentation } from "./public-format";
import type { BaseViewPresentation } from "./rules";
import {
  canBeLanes,
  cardImageOf,
  entryField,
  usualOnCards,
  type BaseViewOptions,
  type IgnoredBasePart,
} from "./view-options";

/**
 * What of a view of a base everybody may read on a public page. Without database access. A type that is not named
 * here is never public, and neither is a formula that reads anything but fields that are public with it.
 */

/** Not those with people, files, times or what lies elsewhere. */
const PUBLIC_TYPES: readonly BaseFieldType[] = [
  "text",
  "long_text",
  "number",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "url",
  "email",
];
/** Never "date" with a time: public pages name none. */
const PUBLIC_RESULTS = ["text", "number", "boolean", "date"];

/** What is held when somebody shows a view, see app.public_base. Fields by id. */
export type PublicBaseDefinition = {
  tableId: string;
  presentation: PublicPresentation;
  /** Those that are shown, in their order. */
  fields: string[];
  filter: BaseViewOptions["filter"];
  sort: BaseViewOptions["sort"];
  /** Null as well for groups by a field that is not public. */
  group: BaseViewOptions["group"];
  /** What each field named above was then. One that is something else now does not count. */
  prints: Record<string, string>;
};

type Named = { name: string; type: BaseFieldType };
export type PublicBasePlan = {
  definition: PublicBaseDefinition;
  fields: Named[];
  /** The groups or the columns of a board, only if they are public. */
  group: Named | null;
  /** What the view shows and the public page does not. `reads`: the field that a formula must not read. */
  excluded: (Named & { reads?: string })[];
  /** What decides which entries there are and in which order, without being public. */
  used: (Named & { for: ("filter" | "sort")[] })[];
  /** Groups that the public page leaves out. */
  hiddenGroup: Named | null;
  /** How many more fields the table has. */
  hiddenCount: number;
};
export type PublicBaseRefusal =
  /** The view holds something that is different for everybody who reads it. */
  | "own_filter"
  /** Its filter, order or groups name something that is gone or not available. */
  | "unavailable_filter"
  /** They depend on what lies elsewhere, see readsElsewhere. */
  | "linked_filter"
  /** Shows entries in a way that a public page does not know. */
  | "unknown_presentation";

/** The fields that each formula reads, by id. */
export type FormulaUses = ReadonlyMap<string, string[]>;

/** What of a definition decides whether a value is the same kind of thing as when it was shown. */
const printOf = (
  { id, type, link, lookup, formula }: BaseField,
  uses: FormulaUses,
) =>
  JSON.stringify([
    type,
    ...(link
      ? [link.kind, link.target?.tableId ?? null, link.target?.fieldId ?? null]
      : []),
    ...(lookup
      ? [
          lookup.linkFieldId,
          lookup.aggregation,
          lookup.target?.fieldId ?? null,
          lookup.target?.type ?? null,
        ]
      : []),
    ...(formula
      ? [
          formula.stored,
          formula.result?.kind ?? null,
          [...(uses.get(id) ?? [])].sort(),
        ]
      : []),
  ]);

/** With what a formula reads of the same table, also over other formulas. */
function printsOf(ids: string[], fields: BaseField[], uses: FormulaUses) {
  const known = new Map(fields.map((field) => [field.id, field]));
  const prints: Record<string, string> = {};
  const waiting = [...ids];
  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    const field = known.get(id);
    if (!field || prints[id] !== undefined) continue;
    prints[id] = printOf(field, uses);
    waiting.push(...(uses.get(id) ?? []));
  }
  return prints;
}

/** The first field that keeps a formula from being public, null when there is none. */
function readsHidden(
  field: BaseField,
  shown: ReadonlySet<string>,
  uses: FormulaUses,
) {
  return (uses.get(field.id) ?? []).find((id) => !shown.has(id)) ?? null;
}

/** Of these fields the ones that may be public together. */
export function publicAmong(
  offered: BaseField[],
  uses: FormulaUses,
): BaseField[] {
  let left = offered.filter(({ type, formula }) =>
    type === "formula"
      ? // Without its text nobody knows what it reads.
        formula?.stored != null &&
        formula.result !== null &&
        PUBLIC_RESULTS.includes(formula.result.kind) &&
        !(formula.result.kind === "date" && formula.result.time)
      : PUBLIC_TYPES.includes(type),
  );
  for (;;) {
    const shown = new Set(left.map(({ id }) => id));
    const kept = left.filter(
      (field) =>
        field.type !== "formula" || readsHidden(field, shown, uses) === null,
    );
    if (kept.length === left.length) return kept;
    left = kept;
  }
}

/** What the view shows, in its order: as the interface does. */
function shownIn(
  fields: BaseField[],
  { fields: chosen, group, imageField }: BaseViewOptions,
  presentation: BaseViewPresentation,
): BaseField[] {
  const [first, ...others] = fields;
  const isCards = presentation === "gallery" || presentation === "board";
  const image =
    isCards && cardImageOf(others, { presentation, imageField })?.id;
  const offered = isCards
    ? others.filter(
        ({ id }) =>
          id !== image && !(presentation === "board" && id === group?.fieldId),
      )
    : others;
  const beside = chosen
    ? chosen.flatMap((id) => offered.find((field) => field.id === id) ?? [])
    : isCards
      ? usualOnCards(
          offered.filter(({ type }) => type !== "button"),
          (field) => comparedAs(entryField(field))?.type,
        )
      : offered;
  return first ? [first, ...beside] : beside;
}

const named = ({ name, type }: BaseField): Named => ({ name, type });

const PERSON_TYPES: readonly string[] = ["person", "created_by", "updated_by"];

/**
 * Whether what the field holds comes from elsewhere, also over formulas. Without the right to see that, or once it
 * is in the trash, it looks empty to the publisher, and a filter by it would let in entries it was to keep out. A
 * formula reads the name of a person, which that person changes, while a filter by the field itself knows the account.
 */
function readsElsewhere(id: string, fields: BaseField[], uses: FormulaUses) {
  const known = new Map(fields.map((field) => [field.id, field]));
  return Object.keys(printsOf([id], fields, uses)).some((each) => {
    const { type } = known.get(each)!;
    return (
      ["link", "lookup", "file"].includes(type) ||
      (each !== id && PERSON_TYPES.includes(type)) ||
      // What a formula reads of another table.
      (uses.get(each) ?? []).some((used) => !known.has(used))
    );
  });
}

/** What showing this view would make public, or why it cannot be shown. */
export function planPublicBase(
  { tableId, fields }: { tableId: string; fields: BaseField[] },
  uses: FormulaUses,
  options: BaseViewOptions,
  presentation: BaseViewPresentation,
  /** What the view names and the options lack for that reason. */
  ignored: IgnoredBasePart[] = [],
): PublicBasePlan | PublicBaseRefusal {
  if (!isPublicPresentation(presentation)) {
    return "unknown_presentation";
  }
  // Without that part it would show other entries than somebody meant it to. A board without a choice has its usual
  // columns.
  if (
    ignored.some(
      ({ key, fieldId }) =>
        key === "filter" ||
        key === "sort" ||
        (key === "group" && fieldId !== null),
    )
  ) {
    return "unavailable_filter";
  }
  const conditions = filterConditions(options.filter);
  const known = new Map(fields.map((field) => [field.id, field]));
  const { sort, group } = options;
  const usedIds = [
    ...new Set([...conditions, ...sort].map(({ fieldId }) => fieldId)),
  ];
  const using = usedIds.flatMap((id) => known.get(id) ?? []);
  if (using.length < usedIds.length || !using.every(isComparable)) {
    return "unavailable_filter";
  }
  if (usedIds.some((id) => readsElsewhere(id, fields, uses))) {
    return "linked_filter";
  }
  const isPerson = (id: string) =>
    PERSON_TYPES.includes(comparedAs(entryField(known.get(id)!))!.type);
  if (
    conditions.some(
      ({ fieldId, values }) => values.includes(ME) && isPerson(fieldId),
    )
  ) {
    return "own_filter";
  }

  const shown = shownIn(fields, options, presentation);
  const groupField = group ? known.get(group.fieldId) : undefined;
  // The columns are what a board shows. Elsewhere a field that is not shown stays hidden as a group, too.
  const isLane =
    presentation === "board" && groupField && canBeLanes(groupField);
  const offered = isLane ? [...shown, groupField] : shown;
  const all = publicAmong(offered, uses);
  const allowed = new Set(all.map(({ id }) => id));
  const listed = shown.filter(({ id }) => allowed.has(id));
  const isGroupShown = groupField !== undefined && allowed.has(groupField.id);
  const definition: PublicBaseDefinition = {
    tableId,
    presentation,
    fields: listed.map(({ id }) => id),
    filter: options.filter,
    sort,
    group: isGroupShown ? group : null,
    prints: printsOf([...allowed, ...usedIds], fields, uses),
  };
  return {
    definition,
    fields: listed.map(named),
    group: isGroupShown ? named(groupField) : null,
    excluded: shown
      .filter(({ id }) => !allowed.has(id))
      .map((field) => {
        const reads =
          field.type === "formula" ? readsHidden(field, allowed, uses) : null;
        return {
          ...named(field),
          ...(reads !== null && { reads: known.get(reads)?.name ?? "" }),
        };
      }),
    used: using
      .filter(({ id }) => !allowed.has(id))
      .map((field) => ({
        ...named(field),
        for: [
          ...(conditions.some(({ fieldId }) => fieldId === field.id)
            ? (["filter"] as const)
            : []),
          ...(sort.some(({ fieldId }) => fieldId === field.id)
            ? (["sort"] as const)
            : []),
        ],
      })),
    hiddenGroup: groupField && !isGroupShown ? named(groupField) : null,
    hiddenCount: fields.filter(
      (field) => !shown.includes(field) && field !== groupField,
    ).length,
  };
}

/** Whether what it holds can be compared at all, as far as the account sees it. */
const isComparable = (field: BaseField) =>
  comparedAs(entryField(field)) !== null &&
  (field.type !== "formula" || field.formula?.stored != null);

/**
 * What of the definition still holds for the table as it is. A field that has become something else is gone, null
 * when that decides which entries there are: leaving out a part of the filter would show more of them.
 */
export function stillPublic(
  { fields: ids, filter, sort, group, prints }: PublicBaseDefinition,
  fields: BaseField[],
  uses: FormulaUses,
): { fields: BaseField[]; group: BaseViewOptions["group"] } | null {
  /** With all that it reads. */
  const isSame = (id: string) => {
    const found = Object.entries(printsOf([id], fields, uses));
    return (
      found.length > 0 && found.every(([each, print]) => prints[each] === print)
    );
  };
  const deciding = [...filterConditions(filter), ...sort];
  if (
    !deciding.every(
      ({ fieldId }) =>
        isSame(fieldId) && !readsElsewhere(fieldId, fields, uses),
    )
  ) {
    return null;
  }
  const known = new Map(fields.map((field) => [field.id, field]));
  const wanted = [...new Set([...ids, ...(group ? [group.fieldId] : [])])];
  const kept = publicAmong(
    wanted.flatMap((id) => (isSame(id) ? (known.get(id) ?? []) : [])),
    uses,
  );
  return {
    fields: ids.flatMap((id) => kept.find((field) => field.id === id) ?? []),
    group: group && kept.some(({ id }) => id === group.fieldId) ? group : null,
  };
}
