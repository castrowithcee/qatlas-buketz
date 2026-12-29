/** What a menu offers for a block, whatever that menu looks like. */

import type { EditorState } from "@tiptap/pm/state";
import {
  CALLOUT_LABELS,
  OFFERED_CALLOUT_KINDS,
  PALETTE,
  type PaletteColor,
} from "@/lib/pages/format/types";
import type { IconName } from "../icons";
import { CALLOUT_ICONS } from "./callout-icons";
import {
  addParagraph,
  deleteBlock,
  duplicateBlock,
  moveBlock,
  setCallout,
  styleBlock,
  styleOf,
} from "./block-commands";
import {
  blocksAt,
  nameOfBlocks,
  nodesOf,
  type FindBlocks,
} from "./block-range";
import { catalogOf } from "./catalog";
import { canChange, type Change } from "./change";
import {
  addPageColumn,
  columnAt,
  movePageColumn,
  removePageColumn,
  setPageColumnWidth,
} from "./column-commands";
import { openImageSheet } from "./files/open";
import { linkEntries } from "./links/actions";
import { linkTargetAt } from "./links/convert";
import {
  addColumn,
  addRow,
  alignColumn,
  deleteColumn,
  deleteRow,
  hasHeaderColumn,
  hasHeaderRow,
  heldNotice,
  moveColumn,
  moveRow,
  setColumnWidth,
  tableAt,
  toggleHeaderColumn,
  toggleHeaderRow,
  type Part,
} from "./table-commands";

export type MenuEntry = {
  id: string;
  label: string;
  icon?: IconName;
  /** A colour to show with it. */
  color?: { part: "text" | "background" | "callout"; value: PaletteColor };
  disabled?: boolean;
  /** One of several that can be chosen. */
  checked?: boolean;
  /** With `checked`: on or off by itself. */
  toggle?: boolean;
  /** A line before it. */
  separated?: boolean;
  /** Destroys something. */
  danger?: boolean;
  /** Says something and cannot be chosen. */
  info?: boolean;
  /** What it does. */
  change?: Change;
  /** Leads to more entries instead. */
  entries?: () => MenuEntry[];
  /** Leads to the entries of the block around, see `blockMenu`. */
  level?: number;
  /** Written with other keys, too. In the notation of `aria-keyshortcuts`. */
  shortcut?: string;
};

export const COLOR_LABELS: Record<PaletteColor, string> = {
  gray: "Grau",
  brown: "Braun",
  red: "Rot",
  coral: "Koralle",
  orange: "Orange",
  amber: "Bernstein",
  yellow: "Gelb",
  lime: "Limette",
  green: "Grün",
  mint: "Minze",
  teal: "Türkis",
  cyan: "Cyan",
  sky: "Himmelblau",
  blue: "Blau",
  indigo: "Indigo",
  violet: "Violett",
  purple: "Lila",
  magenta: "Magenta",
  pink: "Pink",
  rose: "Rosé",
};

const ICONS = [
  ["💡", "Glühbirne"],
  ["ℹ️", "Information"],
  ["✅", "Haken"],
  ["⚠️", "Warnzeichen"],
  ["❗", "Ausrufezeichen"],
  ["❓", "Fragezeichen"],
  ["🔥", "Feuer"],
  ["📌", "Stecknadel"],
  ["📝", "Notiz"],
  ["🎯", "Zielscheibe"],
  ["🚀", "Rakete"],
  ["❤️", "Herz"],
] as const;

/** One entry for each value, with the current one checked. */
const choice = <T>(
  id: string,
  values: readonly (readonly [value: T, label: string])[],
  current: unknown,
  change: (value: T) => Change,
): MenuEntry[] =>
  values.map(([value, label]) => ({
    id: `${id}-${value}`,
    label,
    checked: value === current,
    change: change(value),
  }));

const ALIGNMENTS = [
  [null, "Linksbündig"],
  ["center", "Zentriert"],
  ["right", "Rechtsbündig"],
] as const;

export const colorEntries = (
  part: "text" | "background",
  current: unknown,
  change: (value: PaletteColor | null) => Change,
): MenuEntry[] => [
  {
    id: `${part}-none`,
    label: part === "text" ? "Standardfarbe" : "Kein Hintergrund",
    checked: current === null,
    change: change(null),
  },
  ...PALETTE.map((value) => ({
    id: `${part}-${value}`,
    label: COLOR_LABELS[value],
    color: { part, value },
    checked: value === current,
    change: change(value),
  })),
];

export const calloutKindEntries = (
  current: unknown,
  find: FindBlocks,
): MenuEntry[] =>
  choice(
    "kind",
    OFFERED_CALLOUT_KINDS.map((it) => [it, CALLOUT_LABELS[it]] as const),
    current,
    (kind) => setCallout({ kind }, find),
  ).map((entry, at) => ({
    ...entry,
    icon: CALLOUT_ICONS[OFFERED_CALLOUT_KINDS[at]!],
  }));

export const calloutColorEntries = (
  current: unknown,
  find: FindBlocks,
): MenuEntry[] => [
  {
    id: "callout-color-none",
    label: "Farbe der Art",
    checked: current === null,
    change: setCallout({ color: null }, find),
  },
  ...PALETTE.map((value) => ({
    id: `callout-color-${value}`,
    label: COLOR_LABELS[value],
    color: { part: "callout" as const, value },
    checked: value === current,
    change: setCallout({ color: value }, find),
  })),
];

function tableEntries(state: EditorState): MenuEntry[] {
  const place = tableAt(state);
  if (!place) return [];
  const { table, row, column } = place;
  const { attrs } = table.child(row).child(column);
  return [
    {
      id: "row",
      label: "Zeile",
      icon: "table",
      entries: () => [
        {
          id: "row-above",
          label: "Zeile darüber",
          icon: "up",
          change: addRow(-1),
        },
        {
          id: "row-below",
          label: "Zeile darunter",
          icon: "down",
          change: addRow(1),
        },
        {
          id: "row-up",
          label: "Nach oben verschieben",
          icon: "up",
          separated: true,
          change: moveRow(-1),
        },
        {
          id: "row-down",
          label: "Nach unten verschieben",
          icon: "down",
          change: moveRow(1),
        },
        ...heldEntry(state, "row"),
        {
          id: "row-header",
          label: "Erste Zeile ist Kopfzeile",
          separated: true,
          checked: hasHeaderRow(table),
          toggle: true,
          change: toggleHeaderRow,
        },
        {
          id: "row-delete",
          label: "Zeile löschen",
          icon: "trash",
          separated: true,
          danger: true,
          change: deleteRow,
        },
      ],
    },
    {
      id: "column",
      label: "Spalte der Tabelle",
      icon: "columns",
      entries: () => [
        {
          id: "column-left",
          label: "Spalte links",
          icon: "insertLeft",
          change: addColumn(-1),
        },
        {
          id: "column-right",
          label: "Spalte rechts",
          icon: "insertRight",
          change: addColumn(1),
        },
        {
          id: "column-back",
          label: "Nach links verschieben",
          icon: "insertLeft",
          separated: true,
          change: moveColumn(-1),
        },
        {
          id: "column-forth",
          label: "Nach rechts verschieben",
          icon: "insertRight",
          change: moveColumn(1),
        },
        ...heldEntry(state, "column"),
        {
          id: "column-header",
          label: "Erste Spalte ist Kopfspalte",
          separated: true,
          checked: hasHeaderColumn(table),
          toggle: true,
          change: toggleHeaderColumn,
        },
        {
          id: "column-align",
          label: "Ausrichtung",
          entries: () =>
            choice("column-align", ALIGNMENTS, attrs.align, alignColumn),
        },
        {
          id: "column-width",
          label: "Breite",
          entries: () =>
            choice(
              "column-width",
              [
                [null, "Automatisch"],
                [120, "Schmal"],
                [200, "Mittel"],
                [320, "Breit"],
                [480, "Sehr breit"],
              ],
              attrs.colwidth?.[0] ?? null,
              setColumnWidth,
            ),
        },
        {
          id: "column-delete",
          label: "Spalte löschen",
          icon: "trash",
          separated: true,
          danger: true,
          change: deleteColumn,
        },
      ],
    },
  ];
}

/** Why a row or column cannot be moved now. */
function heldEntry(state: EditorState, part: Part): MenuEntry[] {
  const label = heldNotice(state, part);
  return label ? [{ id: `${part}-held`, label, info: true }] : [];
}

function pageColumnEntries(state: EditorState): MenuEntry[] {
  const place = columnAt(state);
  if (!place) return [];
  const { width } = place.columns.child(place.index).attrs;
  return [
    {
      id: "page-column",
      label: "Spalte der Seite",
      icon: "columns",
      entries: () => [
        {
          id: "page-column-add",
          label: "Spalte rechts",
          change: addPageColumn,
        },
        {
          id: "page-column-back",
          label: "Nach links verschieben",
          change: movePageColumn(-1),
        },
        {
          id: "page-column-forth",
          label: "Nach rechts verschieben",
          change: movePageColumn(1),
        },
        {
          id: "page-column-width",
          label: "Breite",
          entries: () =>
            choice(
              "page-column-width",
              [
                [null, "Automatisch"],
                [25, "25 Prozent"],
                [33, "33 Prozent"],
                [50, "50 Prozent"],
                [67, "67 Prozent"],
                [75, "75 Prozent"],
              ],
              width,
              setPageColumnWidth,
            ),
        },
        {
          id: "page-column-remove",
          label: "Spalte auflösen, Inhalt behalten",
          change: removePageColumn,
        },
      ],
    },
  ];
}

function linkMenuEntries(state: EditorState): MenuEntry[] {
  const found = linkTargetAt(state);
  const entries = found ? linkEntries(state, found) : [];
  if (entries.length === 0) return [];
  return [
    {
      id: "link",
      label: "Link darstellen",
      icon: "link",
      entries: () => entries,
    },
  ];
}

/**
 * The entries for the selected blocks. With a level those for a block around them, such as the callout a paragraph
 * stands in. What is not possible is disabled.
 */
export function blockMenu(
  state: EditorState,
  level = 0,
): { title: string; entries: MenuEntry[] } | null {
  const find = blocksAt(level);
  const blocks = find(state);
  if (!blocks) return null;
  const [first, second] = nodesOf(blocks);
  const own = second ? undefined : first!;
  const outer = blocksAt(level + 1)(state);
  const colors = (part: "color" | "background") => () =>
    colorEntries(
      part === "color" ? "text" : "background",
      styleOf(state.doc, blocks, part),
      (value) => styleBlock(part, value, find),
    );
  const canStyle = canChange(state, styleBlock("color", null, find));

  const entries: MenuEntry[] = [
    {
      id: "up",
      label: "Nach oben verschieben",
      icon: "up",
      change: moveBlock(-1, find),
      shortcut: "Alt+Shift+ArrowUp",
    },
    {
      id: "down",
      label: "Nach unten verschieben",
      icon: "down",
      change: moveBlock(1, find),
      shortcut: "Alt+Shift+ArrowDown",
    },
    {
      id: "duplicate",
      label: "Duplizieren",
      icon: "copy",
      change: duplicateBlock(find),
      shortcut: "Control+D",
    },
    {
      id: "convert",
      label: "Umwandeln in",
      icon: "convert",
      entries: () =>
        catalogOf(state.schema).flatMap(({ id, label, icon, convert }) =>
          convert
            ? [{ id: `convert-${id}`, label, icon, change: convert(find) }]
            : [],
        ),
    },
    ...(level === 0 ? linkMenuEntries(state) : []),
    ...(level === 0 ? tableEntries(state) : []),
    ...(own?.type.name === "columns" || level === 0
      ? pageColumnEntries(state)
      : []),
    ...(own?.type.name === "image"
      ? [
          {
            id: "image",
            label: "Bildangaben",
            icon: "edit" as const,
            change: openImageSheet,
          },
        ]
      : []),
    ...(own?.type.name === "callout"
      ? [
          {
            id: "kind",
            label: "Art des Hinweises",
            icon: "callout" as const,
            entries: () => calloutKindEntries(own.attrs.kind, find),
          },
          {
            id: "callout-color",
            label: "Farbe des Hinweises",
            icon: "palette" as const,
            entries: () => calloutColorEntries(own.attrs.color, find),
          },
          {
            id: "icon",
            label: "Symbol",
            icon: "callout" as const,
            entries: () =>
              choice<string | null>(
                "icon",
                [
                  [null, "Kein Symbol"],
                  ...ICONS.map(([it, name]) => [it, `${it} ${name}`] as const),
                ],
                own.attrs.icon,
                (icon) => setCallout({ icon }, find),
              ),
          },
        ]
      : []),
    ...(canStyle
      ? [
          {
            id: "color",
            label: "Textfarbe",
            icon: "color" as const,
            entries: colors("color"),
          },
          {
            id: "background",
            label: "Hintergrund",
            icon: "highlight" as const,
            entries: colors("background"),
          },
          {
            id: "align",
            label: "Ausrichtung",
            icon: "alignLeft" as const,
            entries: () =>
              choice(
                "align",
                ALIGNMENTS,
                styleOf(state.doc, blocks, "align"),
                (value) => styleBlock("align", value, find),
              ),
          },
        ]
      : []),
    {
      id: "before",
      label: "Davor schreiben",
      icon: "plus",
      change: addParagraph(-1, find),
    },
    {
      id: "after",
      label: "Dahinter schreiben",
      icon: "plus",
      change: addParagraph(1, find),
    },
    ...(outer
      ? [
          {
            id: "around",
            label: `Umgebender Baustein: ${nameOfBlocks(outer)}`,
            icon: "around" as const,
            level: level + 1,
          },
        ]
      : []),
    {
      id: "delete",
      label: "Löschen",
      icon: "trash",
      change: deleteBlock(find),
    },
  ];
  return {
    title: nameOfBlocks(blocks),
    entries: withPossible(state, entries),
  };
}

/** Marks what cannot be done. Entries that lead to others are looked at when these are shown. */
export const withPossible = (
  state: EditorState,
  entries: MenuEntry[],
): MenuEntry[] =>
  entries.map((entry) => ({
    ...entry,
    disabled: entry.change ? !canChange(state, entry.change) : false,
    ...(entry.entries && {
      entries: () => withPossible(state, entry.entries!()),
    }),
  }));
