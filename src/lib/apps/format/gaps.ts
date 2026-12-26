import type { EntryField } from "@/lib/bases/entry";
import { filterConditions, type BaseFilter } from "@/lib/bases/entry-filter";
import {
  baseViewOptionsSchema,
  chartQuery,
  resolveBaseViewOptions,
  type BaseViewSource,
} from "@/lib/bases/view-options";
import {
  checkFieldValue,
  holdsNoValue,
  isComputed,
  type BaseFieldType,
} from "@/lib/fields/value";
import type { AppView } from "./published";
import type { AppBlock, AppDocument } from "./schema";

/** What the base offers now, without what is in the trash. */
export type AppSource = {
  tables: ReadonlyMap<
    string,
    BaseViewSource & {
      /** By the field that has them, the options that can still be chosen. */
      choosable: ReadonlyMap<string, ReadonlySet<string>>;
      /** The fields that every entry has to fill and that have no default. Only of tables that forms add to. */
      demanded: ReadonlySet<string>;
    }
  >;
  /** Where the link fields to a table of the same base lead to, of those in own and in forms. */
  links: ReadonlyMap<string, string>;
  views: ReadonlyMap<string, AppView>;
  /** Those that a button starts for one entry, with their table. */
  rules: ReadonlyMap<string, string>;
  /** Those that a button names, with their table. */
  entries: ReadonlyMap<string, string>;
  /** What visibleTo can name. */
  grants: ReadonlySet<string>;
  /** The files that the sign-in can show, with the version that counts now. */
  pictures: ReadonlyMap<string, number>;
};

/** A binding that leads nowhere. Only for those who manage the base: others just do not see what it is about. */
export type AppGap = {
  /** Null when it is about the sign-in. */
  pageId: string | null;
  /** Null when it is about the page itself. */
  blockId: string | null;
  /**
   * editable: the field cannot be written, so it is only read. filter: without the condition there would be more.
   * required: the table demands a field that the form neither asks for nor presets, so nobody can send it.
   */
  part:
    | "table"
    | "field"
    | "editable"
    | "preset"
    | "required"
    | "own"
    | "view"
    | "filter"
    | "rule"
    | "entry"
    | "grant"
    | "picture";
  /** Of what is missing, for preset and filter of the field. Of the block for a button that names no entry. */
  id: string;
  /** unfit: it is there and is not what this place takes, such as a link that became a text. */
  reason: "missing" | "unfit";
  /** Of a condition the single value that is missing. */
  value?: string | number | boolean;
};

/** The version of the file behind the sign-in, null for none that can be shown. */
export function pictureVersion(
  { signIn }: AppDocument,
  { pictures }: Pick<AppSource, "pictures">,
): number | null {
  const background = signIn?.background;
  return background?.kind === "file"
    ? (pictures.get(background.fileId) ?? null)
    : null;
}

const hasValue = ({ type }: { type: BaseFieldType }) => !holdsNoValue(type);
const isWritten = ({ type }: { type: BaseFieldType }) =>
  !isComputed(type) && !holdsNoValue(type);
/** Whether an app can let it be changed at all: links and files are only read as long as nothing offers what to choose. */
export const isChangeable = (field: { type: BaseFieldType }) =>
  isWritten(field) && field.type !== "link" && field.type !== "file";
const hasType = (type: BaseFieldType) => (field: { type: BaseFieldType }) =>
  field.type === type;

type FormBlock = Extract<AppBlock, { type: "form" }>;
type Preset = NonNullable<FormBlock["presets"]>[number];
/** No accounts, which would stay in every version when they are deleted, and no values of entries. */
function takesPreset(
  { id, type }: EntryField,
  preset: Preset,
  choosable: ReadonlyMap<string, ReadonlySet<string>>,
) {
  if ("computed" in preset) return type === "date";
  if (type === "link" || type === "file") return false;
  return checkFieldValue(type, preset.value, {
    optionIds: choosable.get(id) ?? new Set(),
    accountIds: new Set(),
  }).ok;
}

/** The fields that the table demands and that the form leaves out. */
export function notAsked(
  { tableId, fields, presets = [] }: FormBlock,
  { tables }: AppSource,
): string[] {
  const named = new Set([...fields, ...presets].map(({ fieldId }) => fieldId));
  const demanded = tables.get(tableId)?.demanded ?? [];
  return [...demanded].filter((id) => !named.has(id));
}

/**
 * What leads nowhere. Of what is missing it names the table or view alone and not everything that hangs on it. For
 * those without a right in the base app.shown_app judges the same.
 */
export const findGaps = (app: AppDocument, source: AppSource): AppGap[] =>
  collectGaps(app, source, false);

function collectGaps(
  app: AppDocument,
  source: AppSource,
  /** Also what cannot be judged, because its table or view is missing. */
  strict: boolean,
): AppGap[] {
  const gaps = new Map<string, AppGap>();
  for (const page of app.pages) {
    let blockId: string | null = null;
    const gap = (
      part: AppGap["part"],
      id: string,
      reason: AppGap["reason"],
      value?: AppGap["value"],
    ) => {
      const found: AppGap = { pageId: page.id, blockId, part, id, reason };
      if (value !== undefined) found.value = value;
      gaps.set(keyOf(found), found);
    };
    const checkField = (
      tableId: string | undefined,
      part: AppGap["part"],
      id: string,
      fits: (field: EntryField) => boolean = () => true,
    ) => {
      const table = tableId === undefined ? null : source.tables.get(tableId);
      if (!table) {
        if (strict) gap(part, id, "missing");
        return false;
      }
      const field = table.fields.find((one) => one.id === id);
      if (!field) gap(part, id, "missing");
      else if (!fits(field)) gap(part, id, "unfit");
      else return true;
      return false;
    };
    const checkTable = (id: string) => {
      if (!source.tables.has(id)) gap("table", id, "missing");
    };
    const checkOwn = (
      tableId: string | undefined,
      [first, second]: string[] = [],
    ) => {
      if (!first) return;
      if (!second) {
        checkField(tableId, "own", first, hasType("person"));
        return;
      }
      const isLink = checkField(
        tableId,
        "own",
        first,
        (field) => field.type === "link" && source.links.has(field.id),
      );
      checkField(
        isLink ? source.links.get(first) : undefined,
        "own",
        second,
        hasType("person"),
      );
    };
    const checkFilter = (tableId: string | undefined, filter?: BaseFilter) => {
      if (!filter) return;
      const table = tableId === undefined ? null : source.tables.get(tableId);
      if (!table) {
        for (const { fieldId } of strict ? filterConditions(filter) : [])
          gap("filter", fieldId, "missing");
        return;
      }
      const { ignored } = resolveBaseViewOptions(
        baseViewOptionsSchema.parse({ filter }),
        table,
      );
      for (const { fieldId, value } of ignored) {
        if (fieldId === null) continue;
        const isThere = table.fields.some(({ id }) => id === fieldId);
        const reason = isThere && value === undefined ? "unfit" : "missing";
        gap("filter", fieldId, reason, value);
      }
    };
    /** Without one of its fields a chart would tell another number. */
    const checkChart = (view: AppView) => {
      const table = source.tables.get(view.tableId);
      const { group, chart } = view.options;
      if (!table || view.presentation !== "chart") return;
      const { ignored } = resolveBaseViewOptions(
        baseViewOptionsSchema.parse({ group, chart }),
        table,
      );
      const { value, groupBy } = chartQuery(view.options);
      const drawn = [value, ...groupBy].flatMap((part) =>
        "fieldId" in part ? part.fieldId : [],
      );
      for (const { fieldId } of ignored) {
        if (fieldId === null || !drawn.includes(fieldId)) continue;
        const isThere = table.fields.some(({ id }) => id === fieldId);
        gap("field", fieldId, isThere ? "unfit" : "missing");
      }
    };
    const checkGrants = (visibleTo: string[] = []) => {
      for (const id of visibleTo)
        if (!source.grants.has(id)) gap("grant", id, "missing");
    };

    checkGrants(page.visibleTo);
    const tableId = page.kind === "list" ? page.tableId : undefined;
    if (page.kind === "list") {
      checkTable(page.tableId);
      checkOwn(page.tableId, page.own);
      if (page.subtitleFieldId)
        checkField(page.tableId, "field", page.subtitleFieldId, hasValue);
    }
    for (const block of page.blocks) {
      blockId = block.id;
      checkGrants(block.visibleTo);
      switch (block.type) {
        case "field":
          if (
            checkField(tableId, "field", block.fieldId, hasValue) &&
            block.editable
          )
            checkField(tableId, "editable", block.fieldId, isWritten);
          break;
        case "linked":
          checkField(tableId, "field", block.fieldId, hasType("link"));
          break;
        case "button": {
          const { ruleId, entryId } = block;
          const ofRule = source.rules.get(ruleId);
          if (!ofRule) gap("rule", ruleId, "missing");
          if (page.kind === "list") {
            // It is about the entry that is chosen, so it needs one of that table.
            if (ofRule && ofRule !== tableId) gap("rule", ruleId, "unfit");
            break;
          }
          const ofEntry = entryId && source.entries.get(entryId);
          if (!ofEntry) gap("entry", entryId ?? block.id, "missing");
          else if (ofRule && ofRule !== ofEntry) gap("entry", entryId, "unfit");
          break;
        }
        case "form":
          checkTable(block.tableId);
          for (const { fieldId } of block.fields)
            checkField(
              block.tableId,
              "field",
              fieldId,
              (field) =>
                isChangeable(field) ||
                (field.type === "link" && source.links.has(field.id)),
            );
          for (const preset of block.presets ?? [])
            checkField(block.tableId, "preset", preset.fieldId, (field) =>
              takesPreset(
                field,
                preset,
                source.tables.get(block.tableId)!.choosable,
              ),
            );
          for (const id of notAsked(block, source)) {
            gap("required", id, "missing");
          }
          break;
        case "view": {
          const view = source.views.get(block.viewId);
          if (!view) gap("view", block.viewId, "missing");
          else {
            checkTable(view.tableId);
            checkFilter(view.tableId, view.options.filter);
            checkChart(view);
          }
          checkFilter(view?.tableId, block.filter);
          checkOwn(view?.tableId, block.own);
          for (const id of block.editable ?? [])
            checkField(view?.tableId, "editable", id, isWritten);
        }
      }
    }
  }
  const background = app.signIn?.background;
  if (background?.kind === "file" && !source.pictures.has(background.fileId)) {
    const { fileId: id } = background;
    const found: AppGap = {
      ...{ pageId: null, blockId: null },
      ...{ part: "picture", id, reason: "missing" },
    };
    gaps.set(keyOf(found), found);
  }
  return [...gaps.values()];
}

const keyOf = ({ pageId, blockId, part, id, reason, value }: AppGap) =>
  JSON.stringify([blockId ?? pageId, part, id, reason, value]);

/**
 * What stands in the way of storing `next`: a binding may only lead nowhere when the same block or page of `stored`
 * has it already. So nobody has to repair a page before changing another one. A form may be stored before it asks for
 * everything that its table demands.
 */
export function refusedGaps(
  next: AppDocument,
  stored: AppDocument,
  source: AppSource,
): AppGap[] {
  const known = new Set(collectGaps(stored, source, true).map(keyOf));
  return collectGaps(next, source, true).filter(
    (gap) => gap.part !== "required" && !known.has(keyOf(gap)),
  );
}
