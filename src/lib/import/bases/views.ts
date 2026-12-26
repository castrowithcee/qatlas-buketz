import { ME } from "@/app/_ui/display-options";
import {
  baseViewOptionsSchema,
  type BaseViewOptions,
} from "@/lib/bases/view-options";
import { hasOptions } from "@/lib/fields/value";
import { linksInside, type SourceView } from "./format";
import type { BasePlan, FieldPlan, TablePlan } from "./mapping";

/**
 * The saved views of a source with what its fields, options, persons and entries are in the base. Whatever has
 * no counterpart is left out, never kept with an id of the source. Without database access.
 */

export type ViewTargets = {
  plan: Pick<BasePlan, "tables" | "persons">;
  /** The id in the base of an entry of a table of the source. */
  entry: (table: string, id: string) => string | undefined;
};
export type TranslatedView = {
  /** Null when nothing can be made of the view. */
  options: BaseViewOptions | null;
  /** Whether everything that the source says is in there. */
  isWhole: boolean;
};

/** What the values of a condition are ids of, plain for values as they are. */
type Values =
  | { of: "plain" | "person" | "unknown" }
  | { of: "option"; field: FieldPlan }
  | { of: "entry"; table: string };

const PERSONS = ["person", "created_by", "updated_by"];

function valuesOf(tables: BasePlan["tables"], field: FieldPlan): Values {
  const { source, type } = field;
  const kindOf = (name: string | undefined): Values["of"] =>
    PERSONS.includes(name ?? "")
      ? "person"
      : ["single_select", "multi_select"].includes(name ?? "")
        ? "option"
        : name === "link"
          ? "entry"
          : "plain";
  const own = kindOf(source.formula == null ? source.type : undefined);
  // The export told nothing of what such a formula is compared with.
  if (source.ownFormula && source.formula == null) return { of: "unknown" };
  // The values that such a field now has are texts.
  const isKept = type === source.type || (own === "option" && hasOptions(type));
  if (own !== "plain" && !isKept) return { of: "unknown" };
  if (own === "option") return { of: "option", field };
  if (own === "person") return { of: "person" };
  if (own === "entry") {
    return linksInside(source)
      ? { of: "entry", table: source.link.table }
      : { of: "unknown" };
  }
  if (source.type !== "lookup") return { of: "plain" };
  return lookedUp(tables, field, kindOf);
}

function lookedUp(
  tables: BasePlan["tables"],
  { source, entry, type, target }: FieldPlan,
  kindOf: (name: string | undefined) => Values["of"],
): Values {
  const { link, field: id, aggregation, type: outside } = source.lookup!;
  if (!aggregation) return { of: "unknown" };
  // One that was there already can read something else.
  const here = target?.lookup;
  const isPlain =
    type !== "lookup" ||
    (!!here?.aggregation && kindOf(here.target?.type) === "plain");
  if (id == null) {
    return {
      of: isPlain && kindOf(outside) === "plain" ? "plain" : "unknown",
    };
  }
  const through = tables.get(entry.table!)?.fields.get(link)?.source;
  const read = tables.get(through?.link?.table ?? "")?.fields.get(id);
  // No lookup reads another one, and those that read each other would never end.
  if (!read || read.source.type === "lookup") return { of: "unknown" };
  const values = valuesOf(tables, read);
  const isSame =
    values.of === "plain"
      ? isPlain
      : type === "lookup" &&
        !!here?.target &&
        here.target.fieldId === read.target?.id;
  return isSame ? values : { of: "unknown" };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function translateView(
  view: Pick<SourceView, "options">,
  table: TablePlan,
  { plan, entry }: ViewTargets,
): TranslatedView {
  let isWhole = true;
  const lose = () => {
    isWhole = false;
    return undefined;
  };
  const fieldOf = (id: unknown): FieldPlan | undefined => {
    const field = typeof id === "string" ? table.fields.get(id) : undefined;
    return field?.target && field.entry.action !== "skip" ? field : undefined;
  };
  const targetOf = (id: unknown): string | undefined =>
    fieldOf(id)?.target?.id ?? lose();

  const valueIn = (values: Values, raw: unknown): unknown => {
    if (raw === null || values.of === "plain") return raw;
    if (typeof raw !== "string") return undefined;
    switch (values.of) {
      case "person":
        return raw === ME ? ME : plan.persons.get(raw);
      case "option":
        return values.field.options.get(raw)?.entry.target ?? undefined;
      case "entry":
        return entry(values.table, raw);
      default:
        return undefined;
    }
  };
  const condition = (raw: Record<string, unknown>): unknown => {
    const field = fieldOf(raw.fieldId);
    if (!field || !Array.isArray(raw.values)) return lose();
    const kind = valuesOf(plan.tables, field);
    const values = [
      ...new Set(
        raw.values.map(
          (one) => valueIn(kind, one) ?? (one === null ? null : lose()),
        ),
      ),
    ].filter((one) => one !== undefined);
    return values.length > 0
      ? { ...raw, fieldId: field.target!.id, values }
      : undefined;
  };
  const conditions = (raw: unknown): unknown[] =>
    (Array.isArray(raw) ? raw : []).flatMap((part: unknown) => {
      if (!isObject(part)) return part;
      if (!("conditions" in part)) return condition(part) ?? [];
      const inside = conditions(part.conditions);
      return inside.length > 0 ? { ...part, conditions: inside } : [];
    });
  /** With the field that it names, undefined without that. */
  const named = (raw: unknown): unknown => {
    if (!isObject(raw)) return raw;
    const fieldId = targetOf(raw.fieldId);
    return fieldId && { ...raw, fieldId };
  };
  const byField = (raw: unknown): unknown =>
    isObject(raw)
      ? Object.fromEntries(
          Object.entries(raw).flatMap(([id, value]) => {
            const target = targetOf(id);
            return target ? [[target, value]] : [];
          }),
        )
      : raw;
  const list = (raw: unknown, each: (one: unknown) => unknown): unknown =>
    Array.isArray(raw) ? raw.flatMap((one) => each(one) ?? []) : raw;

  const { filter, sort, group, fields, widths, summaries, imageField, chart } =
    view.options;
  const translated = {
    ...view.options,
    ...(isObject(filter) && {
      filter: { ...filter, conditions: conditions(filter.conditions) },
    }),
    sort: list(sort, named),
    group: named(group) ?? null,
    fields: list(fields, targetOf),
    widths: byField(widths),
    summaries: byField(summaries),
    imageField: imageField === undefined ? undefined : targetOf(imageField),
    chart: isObject(chart)
      ? {
          ...chart,
          value:
            isObject(chart.value) && "fieldId" in chart.value
              ? (named(chart.value) ?? { summary: "count" })
              : chart.value,
          secondGroup: named(chart.secondGroup),
        }
      : chart,
  };
  const { data = null } = baseViewOptionsSchema.safeParse(translated);
  return { options: data, isWhole: isWhole && data !== null };
}

/** The entries that conditions of the views name, by their table in the source. */
export function entriesInViews(
  views: readonly { view: SourceView; table: TablePlan }[],
  plan: ViewTargets["plan"],
): Map<string, Set<string>> {
  const named = new Map<string, Set<string>>();
  const entry = (table: string, id: string) => {
    const ids = named.get(table) ?? new Set<string>();
    named.set(table, ids.add(id));
    return undefined;
  };
  for (const { view, table } of views) {
    translateView(view, table, { plan, entry });
  }
  return named;
}
