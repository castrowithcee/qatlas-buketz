import type { BaseEntry } from "@/lib/bases";
import type { BaseFieldType } from "@/lib/fields/value";
import { valueTexts } from "../../bases/[baseId]/tabellen/[tableId]/entry-text";
import type { ShownAs } from "../../bases/[baseId]/tabellen/[tableId]/types";

/** The values of an entry in an inspected base, in words alone: a picture or a link would load what is noted. */

export type InspectedField = {
  id: string;
  name: string;
  type: BaseFieldType;
  /** How its values read. Null where it depends on something hidden. */
  as: ShownAs | null;
  isList: boolean;
};

export type InspectedValue = {
  type: BaseFieldType;
  texts: string[];
  /** Whether the texts are apart from each other, such as options. */
  isList: boolean;
  /** How many there are beyond the texts. */
  more: number;
  hidden: number;
  unavailable: number;
};

const APART: readonly BaseFieldType[] = [
  "single_select",
  "multi_select",
  "link",
  "file",
];

/** `people`: names by the id of the account. */
export function inspectedValue(
  field: InspectedField,
  { values, links, files, lookups, formulas }: BaseEntry,
  people: Record<string, string>,
): InspectedValue {
  const { id, type, as } = field;
  const shown = (more: Partial<InspectedValue>): InspectedValue => ({
    type: as?.type ?? type,
    texts: [],
    isList: field.isList || APART.includes(as?.type ?? type),
    ...{ more: 0, hidden: 0, unavailable: 0 },
    ...more,
  });
  if (type === "link") {
    const { targets = [], hidden = 0 } = links?.[id] ?? {};
    const all = [values[id] ?? []].flat().length;
    return shown({
      texts: targets.map(({ name }) => name ?? "Ohne Namen"),
      more: all - targets.length,
      hidden,
    });
  }
  if (type === "file") {
    const { files: held = [], hidden = 0, unavailable = 0 } = files?.[id] ?? {};
    return shown({ texts: held.map(({ name }) => name), hidden, unavailable });
  }
  const problem = formulas?.[id];
  if (problem?.status === "unavailable") return shown({ unavailable: 1 });
  if (!as) return shown({ hidden: 1 });
  if (problem) {
    return shown({
      texts: [
        problem.status === "error"
          ? `Fehler: ${problem.message}`
          : "Noch nicht berechnet",
      ],
      isList: false,
    });
  }
  const named = Object.entries(people).map(([id, name]) => ({
    ...{ id, name },
    member: true,
  }));
  const { hidden = 0, more = 0 } = lookups?.[id] ?? {};
  return shown({ texts: valueTexts(as, values[id], named), more, hidden });
}

export const isEmptyValue = ({
  texts,
  more,
  hidden,
  unavailable,
}: InspectedValue) => texts.length + more + hidden + unavailable === 0;
