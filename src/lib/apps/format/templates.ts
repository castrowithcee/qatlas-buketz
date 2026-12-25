import { comparedAs, type EntryField } from "@/lib/bases/entry";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import {
  baseViewOptionsSchema,
  canBeLanes,
  imagesOf,
  usualOnCards,
  type BaseViewOptions,
} from "@/lib/bases/view-options";
import { holdsNoValue, type BaseFieldType } from "@/lib/fields/value";
import { VIEW_NAME_MAX_LENGTH } from "@/lib/views/rules";
import { createBlockId } from "@/lib/pages/format/ids";
import type { AppBlock, AppPage } from "./schema";

/**
 * What a page can begin with, filled with the fields of a table. Nothing in it can be changed by whoever uses the app
 * before somebody allows it.
 */

export const APP_TEMPLATES = [
  "details",
  "dashboard",
  "gallery",
  "board",
  "form",
  "empty",
] as const;
export type AppTemplate = (typeof APP_TEMPLATES)[number];

export type TemplateField = EntryField & {
  name: string;
  isPercent?: boolean;
  /** Whether a form can ask for it. */
  asked: boolean;
  /** Whether a form without it cannot be sent. */
  demanded: boolean;
};
/** With its fields in their order, the first one names the entry. */
export type TemplateTable = { id: string; fields: TemplateField[] };

/** Why a template cannot be filled: there is no field with files, or none whose values can be columns. */
export type TemplateLack = "image" | "lanes";

export function templateLack(
  template: AppTemplate,
  [, ...others]: { type: BaseFieldType }[],
): TemplateLack | null {
  if (template === "gallery") {
    return others.some(({ type }) => type === "file") ? null : "image";
  }
  if (template === "board") {
    return others.some((field) => canBeLanes(field)) ? null : "lanes";
  }
  return null;
}

/** A table with the templates that it cannot fill. */
export type OfferedTable = {
  id: string;
  name: string;
  lacks: Partial<Record<AppTemplate, TemplateLack>>;
};

export const lacksOf = (
  fields: { type: BaseFieldType }[],
): OfferedTable["lacks"] =>
  Object.fromEntries(
    APP_TEMPLATES.flatMap((template) => {
      const lack = templateLack(template, fields);
      return lack ? [[template, lack]] : [];
    }),
  );

/** A view that the page shows and that the base has to have, shared. */
export type TemplateView = {
  /** What the page names it by until it has an id of its own. */
  id: string;
  name: string;
  presentation: BaseViewPresentation;
  options: BaseViewOptions;
};
export type FilledPage = { page: AppPage; views: TemplateView[] };

const MAX_DETAILS = 6;
const MAX_LINKED = 2;
const MAX_NUMBERS = 2;
const MAX_COLUMNS = 5;

/** The entry fills them itself, so they say little about it. */
const OF_THE_ENTRY: BaseFieldType[] = [
  ...(["created_at", "updated_at", "created_by", "updated_by"] as const),
];

/** What says something about the entry in one line, without its name. */
const inOneLine = ([, ...others]: TemplateField[]) =>
  others.filter(
    ({ type }) =>
      !holdsNoValue(type) &&
      !["file", "link", "long_text", ...OF_THE_ENTRY].includes(type),
  );
const onCards = (fields: TemplateField[]) =>
  usualOnCards(inOneLine(fields), (field) => comparedAs(field)?.type);
/** A choice says more about most entries than who is in charge of them. */
const lanesOf = ([, ...others]: TemplateField[]) =>
  others.find(({ type }) => type === "single_select") ??
  others.find(canBeLanes);

type Unplaced = AppBlock extends infer B
  ? B extends AppBlock
    ? Omit<B, "id" | "x" | "y" | "w" | "h">
    : never
  : never;
const place = (
  x: number,
  y: number,
  w: number,
  h: number,
  what: Unplaced,
): AppBlock => ({ id: createBlockId(), x, y, w, h, ...what }) as AppBlock;

/** The image and the name first, then a few fields side by side, a long text and what the entry is linked with. */
function detailBlocks({ fields }: TemplateTable): AppBlock[] {
  const [name, ...others] = fields;
  if (!name) return [];
  const [image] = imagesOf(others);
  const show = (fieldId: string) => ({ type: "field", fieldId }) as const;
  const blocks: AppBlock[] = [];
  const left = image ? 4 : 0;
  const half = (12 - left) / 2;
  if (image) blocks.push(place(0, 0, 4, 6, show(image.id)));
  blocks.push(place(left, 0, 12 - left, 2, { ...show(name.id), large: true }));
  const shown = inOneLine(fields).slice(0, MAX_DETAILS);
  for (const [at, { id }] of shown.entries()) {
    const y = 2 + 2 * Math.floor(at / 2);
    blocks.push(place(left + (at % 2) * half, y, half, 2, show(id)));
  }
  let below = Math.max(...blocks.map(({ y, h }) => y + h));
  const text = others.find(({ type }) => type === "long_text");
  if (text) {
    blocks.push(place(0, below, 12, 3, show(text.id)));
    below += 3;
  }
  const links = others.filter(({ type }) => type === "link");
  for (const { id } of links.slice(0, MAX_LINKED)) {
    blocks.push(place(0, below, 12, 4, { type: "linked", fieldId: id }));
    below += 4;
  }
  return blocks;
}

/** How many fields a new form asks for, beside those that the table demands. */
const FIRST_FIELDS = 6;

/** The fields of a new form over the table, in its order. */
export const firstFields = (
  fields: Pick<TemplateField, "id" | "asked" | "demanded">[],
): { fieldId: string }[] =>
  fields
    .filter(({ asked }) => asked)
    .filter(({ demanded }, at) => at < FIRST_FIELDS || demanded)
    .map(({ id }) => ({ fieldId: id }));

const nameOf = (text: string) =>
  text.length > VIEW_NAME_MAX_LENGTH
    ? `${text.slice(0, VIEW_NAME_MAX_LENGTH - 1).toWellFormed()}…`
    : text;
const optionsOf = (options: Partial<BaseViewOptions>) =>
  baseViewOptionsSchema.parse(options);

/** How many entries there are, what a few numbers come to, the entries by a field, and the entries themselves. */
function dashboardViews({ fields }: TemplateTable) {
  const numbers = fields
    .filter(({ type }, at) => at > 0 && type === "number")
    .slice(0, MAX_NUMBERS);
  const lanes = lanesOf(fields);
  const dated = fields.find(({ type }, at) => at > 0 && type === "date");
  const group = lanes
    ? { fieldId: lanes.id }
    : dated && { fieldId: dated.id, interval: "month" as const };
  const tile = { w: 4, h: 2, presentation: "chart" as const };
  return [
    {
      ...tile,
      name: "Anzahl",
      options: { chart: { kind: "number", value: { summary: "count" } } },
    },
    ...numbers.map(({ id, name, isPercent }) => ({
      ...tile,
      name: `${isPercent ? "Durchschnitt" : "Summe"} ${name}`,
      options: {
        chart: {
          kind: "number",
          value: { summary: isPercent ? "average" : "sum", fieldId: id },
        },
      },
    })),
    ...(group
      ? [
          {
            ...{ w: 12, h: 7, presentation: "chart" as const },
            name: `Einträge nach ${(lanes ?? dated)!.name}`,
            options: {
              group,
              chart: { kind: "column", value: { summary: "count" } },
            },
          },
        ]
      : []),
    {
      ...{ w: 12, h: 6, presentation: "table" as const },
      name: "Alle Einträge",
      options: {
        fields: inOneLine(fields)
          .slice(0, MAX_COLUMNS)
          .map(({ id }) => id),
      },
    },
  ] as {
    w: number;
    h: number;
    name: string;
    presentation: BaseViewPresentation;
    options: Partial<BaseViewOptions>;
  }[];
}

function cardView(
  template: "gallery" | "board",
  { fields }: TemplateTable,
): Omit<TemplateView, "id">[] {
  const [, ...others] = fields;
  const ids = (shown: TemplateField[]) => shown.map(({ id }) => id);
  if (template === "gallery") {
    const [image] = imagesOf(others);
    return image
      ? [
          {
            ...{ name: "Karten", presentation: "gallery" },
            options: optionsOf({
              fields: ids(onCards(fields)),
              imageField: image.id,
            }),
          },
        ]
      : [];
  }
  const lanes = lanesOf(fields);
  return lanes
    ? [
        {
          ...{ name: `Nach ${lanes.name}`, presentation: "board" },
          options: optionsOf({
            fields: ids(onCards(fields.filter((field) => field !== lanes))),
            group: { fieldId: lanes.id },
          }),
        },
      ]
    : [];
}

const SYMBOLS: Record<AppTemplate, string> = {
  details: "panels-top-left",
  dashboard: "layout-dashboard",
  gallery: "image",
  board: "square-kanban",
  form: "clipboard-list",
  empty: "file-text",
};

/**
 * A page of the template. A table is needed for every template but the empty one, and has to have what templateLack
 * asks for.
 */
export function fillPage(
  template: AppTemplate,
  name: string,
  table: TemplateTable | null,
): FilledPage {
  const page = { id: createBlockId(), name, symbol: SYMBOLS[template] };
  if (template === "empty" || !table) {
    return { page: { ...page, kind: "free", blocks: [] }, views: [] };
  }
  if (template === "details") {
    const [subtitle] = onCards(table.fields);
    return {
      page: {
        ...{ ...page, kind: "list", tableId: table.id },
        ...(subtitle && { subtitleFieldId: subtitle.id }),
        blocks: detailBlocks(table),
      },
      views: [],
    };
  }
  if (template === "form") {
    const form: Unplaced = {
      type: "form",
      tableId: table.id,
      title: "Neuer Eintrag",
      fields: firstFields(table.fields),
    };
    return {
      page: { ...page, kind: "free", blocks: [place(0, 0, 7, 10, form)] },
      views: [],
    };
  }
  const placed =
    template === "dashboard"
      ? dashboardViews(table)
      : cardView(template, table).map((view) => ({ ...view, w: 12, h: 12 }));
  const views: TemplateView[] = [];
  const blocks: AppBlock[] = [];
  let [x, y] = [0, 0];
  for (const [at, { w, h, name, presentation, options }] of placed.entries()) {
    const id = `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`;
    if (x + w > 12) [x, y] = [0, y + blocks.at(-1)!.h];
    blocks.push(place(x, y, w, h, { type: "view", viewId: id }));
    views.push({
      ...{ id, name: nameOf(name), presentation },
      options: optionsOf(options),
    });
    x += w;
  }
  return { page: { ...page, kind: "free", blocks }, views };
}

/** The page with the views that the base has for those of the template, by their former ids. */
export const withViews = (
  page: AppPage,
  ids: ReadonlyMap<string, string>,
): AppPage => ({
  ...page,
  blocks: page.blocks.map((block) =>
    block.type === "view"
      ? { ...block, viewId: ids.get(block.viewId) ?? block.viewId }
      : block,
  ),
});
