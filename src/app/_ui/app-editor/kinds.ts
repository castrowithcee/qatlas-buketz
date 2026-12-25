import type { ComponentType } from "react";
import type { AppEditorOptions } from "@/lib/apps";
import type { AppBlock, AppPage, Rect } from "@/lib/apps/format";
import { holdsNoValue } from "@/lib/fields/value";
import { gapBlockName } from "../apps/gap-notes";
import { firstFields } from "../entry-form/form-defaults";
import type { IconName } from "../icons";
import {
  FieldSettings,
  LinkedSettings,
  TextSettings,
  ViewSettings,
} from "./kind-settings";
import { ButtonSettings, FormSettings, noEntryYet } from "./form-settings";

/**
 * The kinds of blocks that the editor offers, in the order of its list. This is the one place that a new kind is added
 * to. Several can be about the same type of a block, as a chart is a view, too.
 */

/** What a new block of the type says about itself, without its id and place. */
type Binding<T extends AppBlock> = T extends AppBlock
  ? Omit<T, "id" | keyof Rect>
  : never;

export type BlockSettingsProps = {
  block: AppBlock;
  page: AppPage;
  options: AppEditorOptions;
  /** Fields that the app uses anywhere as the way to the own entries. */
  ownFields: ReadonlySet<string>;
  /** Inputs one after the other with the same gesture are one step back. */
  onChange: (change: (block: AppBlock) => AppBlock, gesture?: string) => void;
};

export type BlockKind = {
  id: string;
  label: string;
  icon: IconName;
  /** Of a new one. */
  size: Pick<Rect, "w" | "h">;
  /** It is about the chosen entry, so it is only for a page of kind list. */
  onlyOnList?: true;
  /** Whether a block that is there is one of this kind. */
  is: (block: AppBlock, options: AppEditorOptions) => boolean;
  /** What tells the block from others of its kind, such as the name of its field. */
  nameOf: (block: AppBlock, options: AppEditorOptions) => string | undefined;
  /** A new one with a binding that leads somewhere, or why there cannot be any. */
  create: (
    page: AppPage,
    options: AppEditorOptions,
  ) => Binding<AppBlock> | string;
  /** What can be set of it beside its place. */
  Settings?: ComponentType<BlockSettingsProps>;
};

type Table = AppEditorOptions["tables"][number];
type View = Table["views"][number];

const tableOf = (page: AppPage, { tables }: AppEditorOptions) =>
  page.kind === "list"
    ? tables.find(({ id }) => id === page.tableId)
    : undefined;
const fieldName = (block: AppBlock, { tables }: AppEditorOptions) =>
  "fieldId" in block
    ? tables
        .flatMap(({ fields }) => fields)
        .find(({ id }) => id === block.fieldId)?.name
    : undefined;
const viewOf = (block: AppBlock, { tables }: AppEditorOptions) =>
  block.type === "view"
    ? tables.flatMap(({ views }) => views).find(({ id }) => id === block.viewId)
    : undefined;

/** The first one that the page does not show yet, else the first. */
const unused = <T extends { id: string }>(
  all: readonly T[],
  { blocks }: AppPage,
): T | undefined =>
  all.find(
    ({ id }) =>
      !blocks.some(
        (block) =>
          ("fieldId" in block && block.fieldId === id) ||
          ("viewId" in block && block.viewId === id),
      ),
  ) ?? all[0];

/** Of the page's own table when it has one that fits, else of any. */
function viewKind(
  kind: Pick<BlockKind, "id" | "label" | "icon" | "size">,
  fits: (view: View) => boolean,
  why: string,
): BlockKind {
  return {
    ...kind,
    Settings: ViewSettings,
    is(block, options) {
      if (block.type !== "view") return false;
      const view = viewOf(block, options);
      // Nobody knows any more what one was that is gone.
      return view ? fits(view) : kind.id === "view";
    },
    nameOf: (block, options) => viewOf(block, options)?.name,
    create(page, options) {
      const own = tableOf(page, options);
      const tables = [own ?? [], options.tables].flat();
      const views = [
        ...new Set(tables.flatMap(({ views }) => views.filter(fits))),
      ];
      const view = unused(views, page);
      return view ? { type: "view", viewId: view.id } : why;
    },
  };
}

export const BLOCK_KINDS: readonly BlockKind[] = [
  {
    ...{ id: "text", label: "Text", icon: "text" },
    size: { w: 12, h: 1 },
    is: ({ type }) => type === "text",
    nameOf: (block) =>
      block.type === "text" ? shortened(block.text) : undefined,
    create: () => ({ type: "text", text: "Neuer Text" }),
    Settings: TextSettings,
  },
  {
    ...{ id: "field", label: "Feld", icon: "columns" },
    size: { w: 4, h: 2 },
    onlyOnList: true,
    is: ({ type }) => type === "field",
    nameOf: fieldName,
    create(page, options) {
      const table = tableOf(page, options);
      if (!table) return "Die Tabelle dieser Seite gibt es nicht mehr.";
      const fields = table.fields.filter(({ type }) => !holdsNoValue(type));
      const field = unused(fields, page);
      return field
        ? { type: "field", fieldId: field.id }
        : `„${table.name}“ hat kein Feld, das sich zeigen lässt.`;
    },
    Settings: FieldSettings,
  },
  {
    ...{ id: "linked", label: "Verknüpfte Einträge", icon: "link" },
    size: { w: 12, h: 4 },
    onlyOnList: true,
    is: ({ type }) => type === "linked",
    nameOf: fieldName,
    create(page, options) {
      const table = tableOf(page, options);
      if (!table) return "Die Tabelle dieser Seite gibt es nicht mehr.";
      const links = table.fields.filter(({ type }) => type === "link");
      const field = unused(links, page);
      return field
        ? { type: "linked", fieldId: field.id }
        : `„${table.name}“ hat kein Feld vom Typ Verknüpfung.`;
    },
    Settings: LinkedSettings,
  },
  viewKind(
    { id: "view", label: "Ansicht", icon: "table", size: { w: 12, h: 6 } },
    ({ presentation }) => presentation !== "chart",
    "In dieser Base ist noch keine Ansicht geteilt.",
  ),
  viewKind(
    {
      id: "chart",
      label: "Diagramm",
      icon: "chartColumn",
      size: { w: 6, h: 6 },
    },
    ({ presentation, isNumber }) => presentation === "chart" && !isNumber,
    "In dieser Base ist noch kein Diagramm als Ansicht geteilt.",
  ),
  viewKind(
    { id: "number", label: "Kennzahl", icon: "hash", size: { w: 4, h: 2 } },
    ({ isNumber }) => isNumber,
    "In dieser Base ist noch keine Kennzahl als Ansicht geteilt.",
  ),
  {
    ...{ id: "form", label: "Formular", icon: "edit" },
    size: { w: 5, h: 7 },
    is: ({ type }) => type === "form",
    nameOf: (block, { tables }) =>
      block.type === "form"
        ? (block.title ?? tables.find(({ id }) => id === block.tableId)?.name)
        : undefined,
    create(page, options) {
      const table = tableOf(page, options) ?? options.tables[0];
      if (!table) return "In dieser Base gibt es noch keine Tabelle.";
      const fields = firstFields(table);
      return fields.length > 0
        ? {
            type: "form",
            tableId: table.id,
            title: "Neuer Eintrag",
            fields,
          }
        : `„${table.name}“ hat kein Feld, das ein Formular abfragen kann.`;
    },
    Settings: FormSettings,
  },
  {
    ...{ id: "button", label: "Knopf", icon: "button" },
    size: { w: 3, h: 1 },
    is: ({ type }) => type === "button",
    nameOf: (block) =>
      block.type === "button" ? shortened(block.label) : undefined,
    create(page, options) {
      if (page.kind === "free") return newPageButton(options);
      const table = tableOf(page, options);
      if (!table) return "Die Tabelle dieser Seite gibt es nicht mehr.";
      const rule = options.rules.find(({ tableId }) => tableId === table.id);
      return rule
        ? { type: "button", ruleId: rule.id, label: rule.label }
        : `Für „${table.name}“ gibt es noch keine Regel mit Knopf. Regeln legst du in der Base an.`;
    },
    Settings: ButtonSettings,
  },
];

/** Bound to an entry at once: without one the server would not store the draft. */
function newPageButton({
  tables,
  rules,
  entries,
}: AppEditorOptions): Binding<AppBlock> | string {
  const [first] = rules;
  if (!first) {
    return "In dieser Base gibt es noch keine Regel mit Knopf. Regeln legst du in der Base an.";
  }
  for (const { id: ruleId, label, tableId } of rules) {
    const entry = entries.find((one) => one.tableId === tableId);
    if (entry) return { type: "button", ruleId, entryId: entry.id, label };
  }
  return noEntryYet(tables.find(({ id }) => id === first.tableId)?.name);
}

function shortened(text: string) {
  return text.length > 40 ? `${text.slice(0, 40).trimEnd()} …` : text;
}

/** Undefined for one that only the API can add so far. */
export const kindOf = (block: AppBlock, options: AppEditorOptions) =>
  BLOCK_KINDS.find(({ is }) => is(block, options));

/** What a block is called, for the eye as well as for a screen reader. */
export function blockName(block: AppBlock, options: AppEditorOptions): string {
  const kind = kindOf(block, options);
  if (!kind) return gapBlockName(block, {});
  const name = kind.nameOf(block, options);
  return name ? `${kind.label} „${name}“` : kind.label;
}
