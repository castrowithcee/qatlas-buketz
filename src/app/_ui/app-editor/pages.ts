import type { AppEditorOptions } from "@/lib/apps";
import {
  fillPage,
  MAX_BLOCKS,
  MAX_PAGES,
  MAX_ROWS,
  type AppBlock,
  type AppDocument,
  type AppPage,
} from "@/lib/apps/format";

/** Changes of the pages of an app and of what its blocks are bound to, in the manner of document.ts. */

type Table = AppEditorOptions["tables"][number];
type View = Table["views"][number];
type ViewBlock = Extract<AppBlock, { type: "view" }>;

/** The object with the value, without the key for one that says nothing. */
export function withValue<T extends object, K extends keyof T>(
  object: T,
  key: K,
  value: T[K] | undefined | false,
): T {
  const next = { ...object };
  if (value === undefined || value === false) delete next[key];
  else next[key] = value;
  return next;
}

export const addPage = (document: AppDocument, page: AppPage): AppDocument =>
  document.pages.length < MAX_PAGES
    ? { ...document, pages: [...document.pages, page] }
    : document;

export function removePage(document: AppDocument, pageId: string): AppDocument {
  const pages = document.pages.filter(({ id }) => id !== pageId);
  return pages.length < document.pages.length
    ? { ...document, pages }
    : document;
}

/** To the place with this index, held within the list. */
export function movePage(
  document: AppDocument,
  pageId: string,
  to: number,
): AppDocument {
  const from = document.pages.findIndex(({ id }) => id === pageId);
  const at = Math.max(0, Math.min(to, document.pages.length - 1));
  if (from < 0 || from === at) return document;
  const pages = [...document.pages];
  pages.splice(at, 0, ...pages.splice(from, 1));
  return { ...document, pages };
}

/** Bound to the table of the page, so it cannot stay when that is another one. */
const isOfTable = ({ type }: AppBlock) =>
  type === "field" || type === "linked" || type === "button";

export const tableLosses = (page: AppPage) => ({
  blocks: page.blocks.filter(isOfTable),
  own: page.kind === "list" && page.own !== undefined,
  subtitle: page.kind === "list" && page.subtitleFieldId !== undefined,
});

export function changeTable(page: AppPage, tableId: string): AppPage {
  if (page.kind !== "list" || page.tableId === tableId) return page;
  const next = {
    ...page,
    tableId,
    blocks: page.blocks.filter((block) => !isOfTable(block)),
  };
  delete next.own;
  delete next.subtitleFieldId;
  return next;
}

const endOf = (blocks: AppBlock[]) =>
  Math.max(0, ...blocks.map(({ y, h }) => y + h));

/** changeTable, and filled with fields of the table above what stays. Null when there is no room for them. */
export function refillPage(page: AppPage, table: Table): AppPage | null {
  const changed = changeTable(page, table.id);
  const filled = fillPage("details", page.name, table).page;
  if (changed.kind !== "list" || filled.kind !== "list") return null;
  const down =
    endOf(filled.blocks) - Math.min(...changed.blocks.map(({ y }) => y));
  const blocks = [
    ...filled.blocks,
    ...changed.blocks.map((block) => ({ ...block, y: block.y + down })),
  ];
  return blocks.length <= MAX_BLOCKS && endOf(blocks) <= MAX_ROWS
    ? withValue(
        { ...changed, blocks },
        "subtitleFieldId",
        filled.subtitleFieldId,
      )
    : null;
}

/** Fields that any part of the app uses as the way to the own entries. They are only read everywhere. */
export const ownFields = ({ pages }: AppDocument): ReadonlySet<string> =>
  new Set(
    pages.flatMap((page) => [
      ...((page.kind === "list" && page.own) || []),
      ...page.blocks.flatMap(
        (block) => (block.type === "view" && block.own) || [],
      ),
    ]),
  );

/** The ways from an entry of the table to its person, in words. */
export function ownPaths(table: Table, tables: readonly Table[]) {
  return table.fields.flatMap((field): { path: string[]; label: string }[] => {
    if (field.type === "person") {
      return [
        {
          path: [field.id],
          label: `Nur eigene: „${field.name}“ ist die angemeldete Person`,
        },
      ];
    }
    if (!field.link?.sameBase) return [];
    const target = tables.find(({ id }) => id === field.link!.tableId);
    return (target?.fields ?? [])
      .filter(({ type }) => type === "person")
      .map((person) => ({
        path: [field.id, person.id],
        label: `Nur eigene: über „${field.name}“, dort ist „${person.name}“ die angemeldete Person`,
      }));
  });
}

/** The block with another view, without what does not hold there, and that in words. */
export function switchView(
  block: ViewBlock,
  view: View,
  table: Table,
  tables: readonly Table[],
): { block: ViewBlock; dropped: string[] } {
  const isThere = (id: string) => table.fields.some((field) => field.id === id);
  const dropped: string[] = [];
  let next: ViewBlock = { ...block, viewId: view.id };
  const conditions = block.filter?.conditions ?? [];
  if (
    conditions
      .flatMap((part) => ("conditions" in part ? part.conditions : [part]))
      .some(({ fieldId }) => !isThere(fieldId))
  ) {
    next = withValue(next, "filter", undefined);
    dropped.push("der Filter");
  }
  const [first] = block.own ?? [];
  if (first && !isThere(first)) {
    next = withValue(next, "own", undefined);
    dropped.push("„Nur eigene Einträge“");
  }
  if (block.editable) {
    const left =
      view.presentation === "chart"
        ? []
        : block.editable.filter((id) => isThere(id) && view.shows.includes(id));
    if (left.length < block.editable.length) {
      next = withValue(next, "editable", left.length > 0 ? left : undefined);
      const names = block.editable
        .filter((id) => !left.includes(id))
        .map(
          (id) =>
            tables
              .flatMap(({ fields }) => fields)
              .find((field) => field.id === id)?.name ?? "ein gelöschtes Feld",
        );
      dropped.push(`„In der App bearbeitbar“ für ${names.join(", ")}`);
    }
  }
  return { block: next, dropped };
}
