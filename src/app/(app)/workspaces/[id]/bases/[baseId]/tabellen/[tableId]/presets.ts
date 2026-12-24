import { ME } from "@/app/_ui/display-options";
import type { BasePerson } from "@/lib/bases";
import { comparedAs } from "@/lib/bases/entry";
import { isFilterGroup, type BaseCondition } from "@/lib/bases/entry-filter";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { isEditable, textsOf, type Texts } from "./entry-text";
import type { GroupValue } from "./request";
import type { EntryField } from "./types";

/** Conditions that every entry of the view meets. */
const demanded = ({ match, conditions }: BaseViewOptions["filter"]) =>
  match === "any" && conditions.length > 1
    ? []
    : conditions.flatMap((part): BaseCondition[] =>
        !isFilterGroup(part)
          ? [part]
          : part.match === "all" || part.conditions.length === 1
            ? part.conditions
            : [],
      );

/**
 * What a new entry gets where it is added, by field id: the value of its group and those that the
 * filter leaves no choice about. Null when no new entry can be in the group, such as one of a
 * period, a deactivated option or a value that nobody enters.
 */
export function presetsOf(
  { filter, group }: Pick<BaseViewOptions, "filter" | "group">,
  fields: EntryField[],
  people: BasePerson[],
  me: string,
  /** Of the group, undefined for a place without one. */
  value?: GroupValue,
): Texts | null {
  /** The value as its input holds it, null when it cannot be entered. */
  const enter = (fieldId: string, raw: unknown): string[] | null => {
    const field = fields.find(({ id }) => id === fieldId);
    if (!field || !isEditable(field)) return null;
    if (raw === null) return [];
    const { type, options } = field;
    const text = type === "person" && raw === ME ? me : String(raw);
    const choices =
      type === "person"
        ? people.filter(({ member }) => member)
        : type === "single_select" || type === "multi_select"
          ? options.filter(({ active }) => active)
          : null;
    return !choices || choices.some(({ id }) => id === text)
      ? textsOf(text)
      : null;
  };
  const presets: Texts = {};
  for (const { fieldId, comparison, values } of demanded(filter)) {
    if (comparison !== "eq" || values.length !== 1) continue;
    const texts = enter(fieldId, values[0]);
    if (texts) presets[fieldId] = texts;
  }
  if (group && value !== undefined) {
    const field = fields.find(({ id }) => id === group.fieldId);
    const isPeriod =
      field &&
      comparedAs(field)?.type === "date" &&
      (group.interval ?? "day") !== "day";
    const texts =
      isPeriod && value !== null ? null : enter(group.fieldId, value);
    if (!texts) return null;
    presets[group.fieldId] = texts;
  }
  return presets;
}
