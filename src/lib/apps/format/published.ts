import { z } from "zod";
import type { EntryField } from "@/lib/bases/entry";
import { BASE_VIEW_PRESENTATIONS } from "@/lib/bases/rules";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import type { AppGap } from "./gaps";
import type { AppBlock, AppDocument, AppPage } from "./schema";

/**
 * What is published: the document and beside it a copy of the views it names, because whoever only edits the base may
 * change those.
 */

const viewSchema = z.strictObject({
  tableId: z.uuid(),
  name: z.string(),
  presentation: z.enum(BASE_VIEW_PRESENTATIONS),
  options: baseViewOptionsSchema,
});
export type AppView = z.output<typeof viewSchema>;
/** By their id. */
export const appViewsSchema = z.record(z.uuid(), viewSchema);
export type AppViews = z.output<typeof appViewsSchema>;
export type PublishedApp = { app: AppDocument; views: AppViews };

/** Of all copies of one app as JSON, in UTF-8. */
export const MAX_VIEWS_BYTES = 5_000_000;

export const namedViews = (app: AppDocument): string[] => [
  ...new Set(
    app.pages.flatMap(({ blocks }) =>
      blocks.flatMap((block) => (block.type === "view" ? [block.viewId] : [])),
    ),
  ),
];

const MAX_SHOWN_FIELDS = 500;

/**
 * Copies of the views that the document names. One that is missing is left out, and is a gap then as well. A copy
 * always tells its fields, the name among them: a view with all fields would show later ones without being asked.
 */
export function copyViews(
  app: AppDocument,
  views: ReadonlyMap<string, AppView>,
  tables: ReadonlyMap<string, { fields: EntryField[] }>,
): AppViews {
  return Object.fromEntries(
    namedViews(app).flatMap((id) => {
      const view = views.get(id);
      if (!view) return [];
      const all = (tables.get(view.tableId)?.fields ?? []).map(({ id }) => id);
      const chosen = new Set([
        ...all.slice(0, 1),
        ...(view.options.fields ?? all),
      ]);
      const fields = [...chosen].slice(0, MAX_SHOWN_FIELDS);
      return [[id, { ...view, options: { ...view.options, fields } }]];
    }),
  );
}

type Limited = { visibleTo?: string[] };
/** For those without any grant. */
const isForEverybody = ({ visibleTo }: Limited) => visibleTo === undefined;

/**
 * What somebody who uses the app learns of it. Pages and blocks that are held back are gone without a trace, and so
 * are fixed values of forms and conditions: only the server applies them.
 */
export function showApp(
  { app, views }: PublishedApp,
  isSeen: (part: Limited) => boolean = isForEverybody,
): PublishedApp {
  const pages = app.pages.filter(isSeen).map((page): AppPage => {
    const shown = { ...page };
    delete shown.visibleTo;
    return { ...shown, blocks: page.blocks.filter(isSeen).map(showBlock) };
  });
  const shown = { ...app, pages };
  const { filter } = baseViewOptionsSchema.parse({});
  return {
    app: shown,
    views: Object.fromEntries(
      Object.entries(viewsOf(shown, views)).map(([id, view]) => [
        id,
        { ...view, options: { ...view.options, filter } },
      ]),
    ),
  };
}

const viewsOf = (app: AppDocument, views: AppViews): AppViews =>
  Object.fromEntries(
    namedViews(app).flatMap((id) => (views[id] ? [[id, views[id]]] : [])),
  );

function showBlock(block: AppBlock): AppBlock {
  const shown = { ...block };
  delete shown.visibleTo;
  if (shown.type === "form") delete shown.presets;
  if (shown.type === "view") delete shown.filter;
  return shown;
}

/**
 * The same without what its gaps are about, so that nobody notices them. The place of a block stays empty. A page
 * without its table or without the way to the own entries is gone, the latter because it must not show all of them.
 */
export function withoutGaps(
  { app, views }: PublishedApp,
  gaps: AppGap[],
): PublishedApp {
  const byPlace = Map.groupBy(gaps, ({ pageId, blockId }) => blockId ?? pageId);
  const lost = (id: string, ...parts: AppGap["part"][]) =>
    new Set(
      byPlace
        .get(id)
        ?.flatMap((gap) => (parts.includes(gap.part) ? gap.id : [])),
    );
  const pages = app.pages.flatMap((page): AppPage[] => {
    if (lost(page.id, "table", "own").size > 0) return [];
    const blocks = page.blocks.flatMap((block): AppBlock[] => {
      const fields = lost(block.id, "field");
      const editable = lost(block.id, "editable");
      const rest = (byPlace.get(block.id)?.length ?? 0) - editable.size;
      if (block.type === "form" && rest === fields.size) {
        const left = block.fields.filter(({ fieldId }) => !fields.has(fieldId));
        return left.length > 0 ? [{ ...block, fields: left }] : [];
      }
      if (rest > 0) return [];
      if (editable.size === 0) return [block];
      if (block.type === "field") return [{ ...block, editable: false }];
      if (block.type !== "view") return [block];
      const left = block.editable?.filter((id) => !editable.has(id));
      return [{ ...block, editable: left }];
    });
    const left = { ...page, blocks };
    if (left.kind === "list" && lost(page.id, "field").size > 0)
      delete left.subtitleFieldId;
    return [left];
  });
  const left = { ...app, pages };
  return { app: left, views: viewsOf(left, views) };
}
