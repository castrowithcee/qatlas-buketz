import { comparedAs, type EntryField } from "@/lib/bases/entry";
import {
  canBeLanes,
  canGroupBy,
  canSortBy,
  hasPeriods,
  resolveBaseViewOptions,
  type BaseViewOptions,
  type ChartOptions,
} from "@/lib/bases/view-options";
import { holdsNoValue } from "@/lib/fields/value";
import type { AppOption } from "./entries";
import {
  isChangeable,
  notAsked,
  type AppBlock,
  type BlockColors,
  type AppDocument,
  type AppSource,
  type AppView,
  type PublishedApp,
} from "./format";
import type { AppValue } from "./entries";
import type { FormField, OpenAppBlock } from "./use";

/**
 * A draft in the form that the blocks draw, without database access. It follows what app.shown_version and its helpers
 * do with a published version, so that the draft shows what publishing would.
 */

type ViewOptions = Extract<OpenAppBlock, { type: "view" }>["options"];

/** Whether its values can be compared, ordered and summed up, as app.app_tables tells by compared. */
export const isComparable = (field: EntryField | undefined) =>
  !!field &&
  !holdsNoValue(field.type) &&
  field.type !== "file" &&
  (field.type !== "formula" || !!field.kept) &&
  comparedAs(field) !== null;

const without = <T extends object>(value: T): T =>
  Object.fromEntries(
    Object.entries(value).filter(
      ([, entry]) => entry !== undefined && entry !== null,
    ),
  ) as T;

/**
 * What a view in a block draws. stored is the copy as publishing would write it, resolved the same without what the
 * table no longer offers. listed are the fields that it shows, the name of an entry first. Null for a chart that cannot
 * be drawn.
 */
export function drawnView(
  { presentation, options: stored }: AppView,
  resolved: BaseViewOptions,
  fields: EntryField[],
): { options: ViewOptions; listed: string[] } | null {
  const known = new Map(fields.map((field) => [field.id, field]));
  const offered = (ids: (string | undefined)[]) => [
    ...new Set(
      ids.filter((id): id is string => {
        const field = id === undefined ? undefined : known.get(id);
        return !!field && field.type !== "button";
      }),
    ),
  ];
  if (presentation === "chart") {
    const chart: ChartOptions = resolved.chart ?? {
      kind: "column",
      value: { summary: "count" },
    };
    const group = chart.kind === "number" ? null : resolved.group;
    const second = group && chart.kind !== "ring" ? chart.secondGroup : null;
    const value =
      chart.value.summary === "count" ? undefined : chart.value.fieldId;
    const divides = [group, second].every(
      (by) =>
        !by ||
        (isComparable(known.get(by.fieldId)) &&
          canGroupBy(known.get(by.fieldId)!)),
    );
    const type = value && known.get(value);
    if (
      !divides ||
      (value &&
        !(isComparable(type || undefined) && isNumber(type as EntryField)))
    ) {
      return null;
    }
    const listed = offered([group?.fieldId, second?.fieldId, value]);
    return {
      listed,
      options: without({
        fields: [],
        sort: [],
        widths: {},
        summaries: {},
        group: group ?? undefined,
        chart: without({
          kind: chart.kind,
          value: chart.value,
          secondGroup: second ?? undefined,
        }),
      }),
    };
  }
  const image = stored.imageField;
  const group = stored.group?.fieldId;
  const cards = presentation === "gallery" || presentation === "board";
  const listed = offered([
    ...(stored.fields ?? []),
    cards && image && known.get(image)?.type === "file" ? image : undefined,
    presentation === "board" && group && canBeLanes(known.get(group) ?? NONE)
      ? group
      : undefined,
  ]);
  const shown = new Set(listed);
  const comparable = (id: string) =>
    shown.has(id) && isComparable(known.get(id));
  const by = resolved.group;
  const byField = by && known.get(by.fieldId);
  const isGrouped =
    byField &&
    comparable(byField.id) &&
    canGroupBy(byField) &&
    (presentation !== "board" || canBeLanes(byField));
  const only = <T>(all: Record<string, T>, keep: (id: string) => boolean) =>
    Object.fromEntries(Object.entries(all).filter(([id]) => keep(id)));
  return {
    listed,
    options: without({
      fields: listed.filter((id) => stored.fields?.includes(id)),
      sort: resolved.sort.filter(
        ({ fieldId }) => comparable(fieldId) && canSortBy(known.get(fieldId)!),
      ),
      group: isGrouped
        ? without({
            fieldId: by.fieldId,
            descending: by.descending,
            interval: hasPeriods(byField) ? by.interval : undefined,
          })
        : undefined,
      widths: only(resolved.widths, (id) => shown.has(id)),
      summaries: only(resolved.summaries, comparable),
      imageField: cards && image && shown.has(image) ? image : undefined,
      cardSize: resolved.cardSize,
    }),
  };
}

const NONE = { type: "text" as const };
const isNumber = (field: EntryField) => {
  const as = comparedAs(field);
  return !!as && !as.list && as.type === "number";
};

/** What a form tells of a field that it asks for, besides what the document says. */
export type LookOf = (
  fieldId: string,
) => Pick<FormField, "name" | "multiple" | "format" | "options">;

type Draws = {
  /** Null when the view cannot be drawn. */
  view: (block: Extract<AppBlock, { type: "view" }>) =>
    | { name: string; presentation: AppView["presentation"] }
    | (NonNullable<ReturnType<typeof drawnView>> & {
        name: string;
        presentation: AppView["presentation"];
      })
    | null;
  field: (tableId: string | undefined, id: string) => EntryField | undefined;
  lookOf: LookOf;
  source: AppSource;
  /** Fields that say whose an entry is, anywhere in the app. Nobody changes them through it. */
  fixed: ReadonlySet<string>;
};

/** A block as app.shown_version hands it out, and the fields that it names. Null when there is nothing to draw. */
export function drawnBlock(
  block: AppBlock,
  tableId: string | undefined,
  { view, field, lookOf, source, fixed }: Draws,
): { block: OpenAppBlock; named: string[]; changed: string[] } | null {
  const { id, x, y, w, h, background, type } = block;
  const { fill, textColor }: BlockColors = block.type === "view" ? {} : block;
  const frame = without({
    ...{ id, type, x, y, w, h },
    ...{ background, fill, textColor },
  });
  const changeable = (of: string | undefined, key: string) => {
    const found = field(of, key);
    return !!found && isChangeable(found) && !fixed.has(key);
  };
  const done = (
    more: object,
    named: string[] = [],
    changed: string[] = [],
  ) => ({
    block: without({ ...frame, ...more }) as OpenAppBlock,
    named,
    changed,
  });
  switch (block.type) {
    case "text":
      return done({ text: block.text, heading: block.heading });
    case "field": {
      const editable =
        block.editable && changeable(tableId, block.fieldId) ? true : undefined;
      return done(
        { fieldId: block.fieldId, large: block.large, editable },
        [block.fieldId],
        editable ? [block.fieldId] : [],
      );
    }
    case "linked":
      return done({ fieldId: block.fieldId }, [block.fieldId]);
    case "button":
      return done({ label: block.label, color: block.color });
    case "form":
      return done({
        title: block.title,
        thanks: block.thanks,
        fields: block.fields.map(({ fieldId, label, required }) => {
          const { name, ...look } = lookOf(fieldId);
          const demanded = source.tables.get(block.tableId)?.demanded;
          return without({
            fieldId,
            required: demanded?.has(fieldId) || required,
            name: label ?? name,
            type: field(block.tableId, fieldId)!.type,
            ...look,
          });
        }),
        closed: notAsked(block, source).length > 0 || undefined,
      });
    case "view": {
      const drawn = view(block);
      if (!drawn || !("options" in drawn)) return null;
      const { name, presentation, options, listed } = drawn;
      const editable =
        block.editable && presentation !== "chart"
          ? block.editable.filter(
              (key) => listed.includes(key) && changeable(undefined, key),
            )
          : undefined;
      return done(
        { name, presentation, options, editable },
        listed,
        editable ?? [],
      );
    }
  }
}

/** Looks up the options and accounts that the ids of values stand for. */
export type Names = {
  options: ReadonlyMap<string, AppOption>;
  accounts: ReadonlyMap<string, string>;
};

/** A value as app.app_value tells it, undefined for what leads nowhere and for empty lists. */
export function toAppValue(
  value: unknown,
  type: string,
  { options, accounts }: Names,
): AppValue | AppValue[] | undefined {
  if (Array.isArray(value)) {
    const all = value.flatMap(
      (item) =>
        (toAppValue(item, type, { options, accounts }) as
          AppValue | undefined) ?? [],
    );
    return all.length > 0 ? all : undefined;
  }
  if (value === null || value === undefined) return undefined;
  if (type === "single_select" || type === "multi_select") {
    return options.get(value as string);
  }
  if (type === "person" || type === "created_by" || type === "updated_by") {
    const name = accounts.get(value as string);
    return name === undefined ? undefined : { id: value as string, name };
  }
  return typeof value === "number" && !Number.isFinite(value)
    ? undefined
    : (value as AppValue);
}

/** A document with the copies of its views and what publishing it would leave out. */
export type Drawable = {
  document: AppDocument;
  kept: PublishedApp;
  source: AppSource;
};

/** What a view in a block draws, null when it cannot be drawn. */
export function viewOf(
  { kept, source }: Drawable,
  { viewId }: Extract<AppBlock, { type: "view" }>,
) {
  const view = kept.views[viewId];
  const table = view && source.tables.get(view.tableId);
  if (!view || !table) return null;
  const { options } = resolveBaseViewOptions(
    view.options,
    table,
    view.presentation,
  );
  const drawn = drawnView(view, options, table.fields);
  return (
    drawn && {
      ...drawn,
      name: view.name,
      presentation: view.presentation,
      tableId: view.tableId,
      filter: options.filter,
    }
  );
}

/** Fields that say whose an entry is, anywhere in the app. */
const ownFields = ({ pages }: AppDocument) =>
  new Set(
    pages.flatMap((page) =>
      [...(page.kind === "list" ? [page] : []), ...page.blocks].flatMap(
        (part) => ("own" in part ? (part.own ?? []) : []),
      ),
    ),
  );

export function drawnBlocks(
  loaded: Drawable,
  page: AppDocument["pages"][number],
  lookOf: LookOf = () => ({ name: "" }),
) {
  const { kept, source } = loaded;
  const left = kept.app.pages.find(({ id }) => id === page.id);
  const tableId = page.kind === "list" ? page.tableId : undefined;
  return (left?.blocks ?? []).flatMap((block) => {
    // The table of a view is that of its view, of a field the one of the page.
    const table =
      block.type === "view"
        ? kept.views[block.viewId]?.tableId
        : block.type === "form"
          ? block.tableId
          : tableId;
    const find = (of: string | undefined, id: string) =>
      source.tables.get(of ?? table!)?.fields.find((field) => field.id === id);
    const drawn = drawnBlock(block, tableId, {
      view: (one) => viewOf(loaded, one),
      field: find,
      lookOf,
      source,
      fixed: ownFields(loaded.document),
    });
    return drawn ? [drawn] : [];
  });
}
