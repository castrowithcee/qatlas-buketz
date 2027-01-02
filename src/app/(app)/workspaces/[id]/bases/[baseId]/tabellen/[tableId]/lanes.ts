import { createElement } from "react";
import { OptionSign } from "@/app/_ui/option-sign";
import type { MenuItem } from "@/app/_ui/menu";
import type { BasePerson } from "@/lib/bases";
import { groupText } from "./entry-text";
import { sectionKey, type Section } from "./lines";
import { presetsOf } from "./presets";
import type { GroupValue } from "./request";
import type { EntryField } from "./types";

/** One column of a board: the entries with one value of its field, or those without any. */
export type Lane = {
  key: string;
  name: string;
  /** Of an option. */
  color?: string;
  icon?: string | null;
  /** Its entries, also when it has none and the server therefore tells of no such group. */
  section: Section;
  /** The value that an entry gets here, as its input holds it. Null: it only keeps those that it has. */
  texts: string[] | null;
};

const NO_FILTER = { match: "all" as const, conditions: [] };

/**
 * The columns of a board in their order. Every option that can be chosen has one, so that an entry can be
 * brought there. Of the others and of people there are those that entries have.
 */
export function lanesOf(
  field: EntryField,
  sections: Section[],
  people: BasePerson[],
  isDescending = false,
): Lane[] {
  const groups = new Map(sections.map((section) => [section.key, section]));
  const options = field.type === "single_select" ? field.options : [];
  const offered = options.filter(
    ({ id, active }) => active || groups.has(sectionKey(id)),
  );
  if (isDescending) offered.reverse();
  const values = offered.map(({ id }): GroupValue => id);
  // People, and an option that this page does not know yet.
  for (const { group } of sections) {
    const value = group?.value ?? null;
    if (value !== null && !values.includes(value)) values.push(value);
  }
  return [...values, null].map((value) => {
    const key = sectionKey(value);
    const option = options.find(({ id }) => id === value);
    const name = groupText(field, { value }, "day", people);
    const presets = presetsOf(
      { filter: NO_FILTER, group: { fieldId: field.id } },
      [field],
      people,
      "",
      value,
    );
    return {
      key,
      name:
        value === null
          ? `Ohne ${field.name}`
          : option?.active === false
            ? `${name} (deaktiviert)`
            : name,
      ...(option && { color: option.color, icon: option.icon }),
      section: groups.get(key) ?? { key, count: 0, group: { value } },
      texts: presets?.[field.id] ?? null,
    };
  });
}

/** What an entry is to stand directly behind: another one by its id or its place in the column, null for the front. */
export type Behind = string | number | null;

/** Stands in the markup for the id of an entry that is still being loaded. */
export const waitingId = (offset: number) => `line ${offset}`;

/** Where something dropped in a column goes. `from`: the first place there that is drawn. */
export function droppedBehind(after: string | null, from: number): Behind {
  if (after === null) return from > 0 ? from - 1 : null;
  const [, offset] = /^line (\d+)$/.exec(after) ?? [];
  return offset === undefined ? after : Number(offset);
}

const TO = "to:";

/** The ways of a card without dragging it. */
export type CardMoves = {
  /** Within its column, none where a sorting has the say. */
  steps: MenuItem[];
  /** The columns it can go to, with its own one chosen. */
  lanes: MenuItem[];
};

export const cardMoves = (
  lanes: Lane[],
  own: string,
  offset: number,
  count: number,
  isOrdered: boolean,
): CardMoves => ({
  steps: isOrdered
    ? [
        { id: "up", label: "Nach oben", icon: "up", disabled: offset === 0 },
        {
          id: "down",
          label: "Nach unten",
          icon: "down",
          disabled: offset >= count - 1,
        },
      ]
    : [],
  lanes: lanes
    .filter(({ key, texts }) => key === own || texts)
    .map(({ key, name, color, icon }) => ({
      id: TO + key,
      label: name,
      ...(color && { sign: createElement(OptionSign, { color, icon }) }),
      checked: key === own,
    })),
});

/** What an item of cardMoves does, null for the column that the card is in. */
export function chosenMove(
  id: string,
  lanes: Lane[],
  own: string,
  offset: number,
): { to: Lane; behind?: Behind } | null {
  const key = id.startsWith(TO) ? id.slice(TO.length) : own;
  const to = lanes.find((lane) => lane.key === key);
  if (!to || id === TO + own) return null;
  if (id === "up") return { to, behind: offset > 1 ? offset - 2 : null };
  if (id === "down") return { to, behind: offset + 1 };
  return { to };
}
