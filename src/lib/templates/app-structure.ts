import {
  findGaps,
  withoutGaps,
  type AppBlock,
  type AppDocument,
  type AppGap,
  type AppSource,
} from "@/lib/apps/format";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import { knownSymbol } from "@/lib/symbols/library";
import { viewWithoutFixed, type ComparedFields } from "./base-structure";
import type { Omitted } from "./rules";

/**
 * What becomes of the apps of a base in a template and in what is made of it. They never show more than they did.
 * Without database access.
 */

/**
 * The document without the people and days in it, and what cannot stay without them. What only some of those with access
 * to the original see is for nobody but the managers now, because the access stays with the original. For the rest see
 * viewWithoutFixed.
 */
export function appWithoutFixed(
  app: AppDocument,
  fields: ComparedFields,
  inside: ReadonlySet<string>,
  taken: Pick<ReadonlySet<string>, "has">,
): { app: AppDocument; gaps: AppGap[] } {
  const gaps: AppGap[] = [];
  const pages = app.pages.map((page) => {
    const gap = (blockId: string, part: AppGap["part"], id: string) =>
      gaps.push({ pageId: page.id, blockId, part, id, reason: "unfit" });
    const blocks = page.blocks.map((block): AppBlock => {
      const kept = { ...block, ...(block.visibleTo && { visibleTo: [] }) };
      if (kept.type === "form") {
        for (const preset of kept.presets ?? []) {
          const { fieldId } = preset;
          if ("value" in preset && fields.get(fieldId)?.type === "date") {
            gap(kept.id, "preset", fieldId);
          }
        }
      }
      if (kept.type !== "view" || !kept.filter) return kept;
      const options = baseViewOptionsSchema.parse({ filter: kept.filter });
      const left = viewWithoutFixed(options, fields, inside, taken);
      if (!left) gap(kept.id, "filter", kept.viewId);
      return { ...kept, filter: left?.filter ?? kept.filter };
    });
    return { ...page, ...(page.visibleTo && { visibleTo: [] }), blocks };
  });
  return { app: { ...app, pages }, gaps };
}

/**
 * The app without what leads nowhere, as others get to see a published one, and what that has taken away. Null when none
 * of its pages is left. gone: fields that are only texts now, which counts as missing.
 */
export function appWithoutGaps(
  { name, app }: { name: string; app: AppDocument },
  source: AppSource,
  gone: ReadonlySet<string>,
  known: AppGap[] = [],
): { app: AppDocument | null; omitted: Omitted[] } {
  const tables = new Map(
    Array.from(source.tables, ([id, table]) => [
      id,
      { ...table, fields: table.fields.filter((field) => !gone.has(field.id)) },
    ]),
  );
  const gaps = [...findGaps(app, { ...source, tables }), ...known];
  const { pages } = withoutGaps({ app, views: {} }, gaps).app;
  if (pages.length === 0 && app.pages.length > 0) {
    return { app: null, omitted: [{ kind: "app", name }] };
  }
  const left: AppDocument = {
    ...app,
    pages: pages.map(({ symbol, ...page }) => ({
      ...page,
      // The library may have lost it.
      ...(symbol && knownSymbol(symbol) && { symbol }),
    })),
  };
  if (app.signIn && gaps.some(({ part }) => part === "picture")) {
    left.signIn = { ...app.signIn, background: { kind: "color" } };
  }
  return { app: left, omitted: lostParts(name, app, left) };
}

/** A page by its name, a block by its type. */
function lostParts(
  name: string,
  before: AppDocument,
  after: AppDocument,
): Omitted[] {
  const kept = new Set(
    after.pages.flatMap(({ id, blocks }) => [id, ...blocks.map((it) => it.id)]),
  );
  return before.pages.flatMap((page): Omitted[] => {
    const told = `${name}: ${page.name}`;
    return kept.has(page.id)
      ? page.blocks
          .filter(({ id }) => !kept.has(id))
          .map(({ type }) => ({ kind: "app_block", name: `${told}: ${type}` }))
      : [{ kind: "app_page", name: told }];
  });
}
