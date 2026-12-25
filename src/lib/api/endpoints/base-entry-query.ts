import { z } from "zod";
import type { BaseCondition, BaseFilter } from "@/lib/bases/entry-filter";
import {
  BASE_COMPARISONS,
  BASE_INTERVALS,
  MAX_CONDITION_VALUES,
  MAX_CONDITIONS,
  MAX_GROUPS,
  MAX_SORT_FIELDS,
  MAX_SUMMARY_FIELDS,
  type BaseComparison,
} from "@/lib/bases/rules";
import { baseFilterSchema } from "@/lib/bases/view-options";
import type { Endpoint } from "../contract";
import {
  cursorParam,
  formatParam,
  jsonParam,
  listQuery,
  selectFields,
} from "../query";
import { baseEntrySchema } from "./base-entries";
import { baseFieldTableParamsSchema } from "./base-fields";

/** Lists and summaries of the entries of a table of a base, part of the area of the bases. */

const FIELD_NAME = /^values\.(.*)$/s;
const isFieldName = (name: string) =>
  z.uuid().safeParse(FIELD_NAME.exec(name)?.[1]).success;
/** The ids that names such as values.<fieldId> stand for. */
const fieldIds = (names: string[]) =>
  names.flatMap((name) => FIELD_NAME.exec(name)?.[1]?.toLowerCase() ?? []);

const names = (
  fits: (name: string) => boolean,
  expected: string,
  most = Infinity,
) =>
  z.string().superRefine((text, ctx) => {
    const all = text.split(",");
    const unknown = all.find((name) => !fits(name));
    if (unknown !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: `Unknown field '${unknown.slice(0, 50)}'. Expected ${expected}.`,
      });
    } else if (all.length > most) {
      ctx.addIssue({ code: "custom", message: `At most ${most} fields.` });
    }
  });

const isComparison = (name: string): name is BaseComparison =>
  (BASE_COMPARISONS as readonly string[]).includes(name);
const listed = (value: unknown) => (Array.isArray(value) ? value : [value]);

/** Conditions by field, all of which have to be met. */
const conditionMap = z
  .record(z.uuid(), z.unknown())
  .transform((filter, ctx): BaseCondition[] =>
    Object.entries(filter).flatMap(([fieldId, wanted]) => {
      const comparisons =
        typeof wanted === "object" && wanted !== null && !Array.isArray(wanted)
          ? Object.entries(wanted)
          : [["eq", wanted] as const];
      return comparisons.flatMap(([comparison, value]) => {
        if (isComparison(comparison)) {
          return [{ fieldId, comparison, values: listed(value) }];
        }
        ctx.addIssue({
          code: "custom",
          message: `'${fieldId}': Unknown comparison '${comparison.slice(0, 50)}'. Allowed: ${BASE_COMPARISONS.join(", ")}.`,
        });
        return [];
      });
    }),
  );

/**
 * In the query string like the filters of every other list, so that a token that may only read can
 * use it. The fields and values themselves are checked against the table.
 */
const filterParam = jsonParam
  .transform((filter, ctx): BaseCondition[] | BaseFilter => {
    const nested =
      typeof filter === "object" &&
      filter !== null &&
      ("match" in filter || "conditions" in filter);
    const checked = nested
      ? baseFilterSchema.safeParse(filter)
      : conditionMap.safeParse(filter);
    if (checked.success) return checked.data;
    for (const { message, path } of checked.error.issues) {
      ctx.addIssue({ code: "custom", message, path });
    }
    return z.NEVER;
  })
  .optional()
  .meta({
    description: [
      `Only entries that meet every condition, at most ${MAX_CONDITIONS} in all: a JSON object of fieldId to a value, a list of values, any of which may match, or an object of comparisons. Example: {"<fieldId>": ["<optionId>", null], "<fieldId>": {"gte": 10, "lt": 20}}.`,
      `eq, the same as a value or a list alone, and ne take one or up to ${MAX_CONDITION_VALUES} values, ne matches entries with none of them. null is the empty value, which differs from 0 and false: {"ne": null} matches entries with any value, {"ne": 5} also those without one.`,
      "A link is compared by the id of what it leads to, with eq and ne, and matches when it leads to one of them. What the account may not see is the same as no link at all, and an id of it finds nothing like one that does not exist.",
      "A field of type file takes only null, with eq for entries without a file and ne for those with one. Files that the account may not see and those in the trash do not count.",
      "A lookup is compared like a field of the type of its value. A list only takes eq and ne and matches when it holds one of the values, also of those beyond the first ones. A lookup of something that the account may not see is empty at every entry and takes any comparison.",
      "A formula is compared like a field of the type of its result, a list like that of a lookup. One with an error is empty, and so is one whose result is not available to the account. One of something that the account may not see takes any comparison. A formula whose field does not have formula.kept is calculated for all entries that the other conditions find, in sort, groupBy and summarize as well: 422 calculation_too_long when that takes more than about ten seconds, never a part of the result.",
      "lt, lte, gt and gte take one number, date or time and never match an empty value. contains takes one or several texts and matches a text, long_text, url or email that holds one of them, regardless of case and without wildcards.",
      "A single_select or multi_select is compared by option id, also of an inactive option, and a multi_select matches when it holds one of them. person, created_by and updated_by are compared by account id, created_at and updated_at with a time as ISO 8601 or a date, which is that whole day in UTC.",
      'Conditions of which one is enough, and groups of them, take the form of the filter of a saved view instead: {"match": "any", "conditions": [{"fieldId": "<fieldId>", "comparison": "eq", "values": ["<optionId>", null]}, {"match": "all", "conditions": [...]}]}. match is all or any, a group holds conditions alone, values is always a list, and a group without conditions counts as left out. Whoever sends the filter of a view puts the id of the account in place of "ich".',
      "The whole address has to stay below about 8 KB, which holds 20 conditions and more.",
    ].join(" "),
  });

const sortParam = names(isFieldName, "values.<fieldId>", MAX_SORT_FIELDS)
  .optional()
  .meta({
    description: `Comma separated list of up to ${MAX_SORT_FIELDS} fields as values.<fieldId>, the first one counts most. Entries that are equal, and all without this parameter, stand in the order of the table. Empty values come last in both directions. Options follow their order, a multi_select the first of its options, accounts their name, texts their first 100 characters regardless of case. A link follows the name of the first thing it leads to that the account may see, a lookup its value, but a list and a field of type file have no order.`,
  });
const orderParam = z
  .string()
  .regex(/^(asc|desc)(,(asc|desc))*$/, "Expected asc or desc.")
  .optional()
  .meta({
    description:
      "asc or desc, as a comma separated list with one for each field of sort. Default asc.",
  });

export const BASE_ENTRY_CORE_FIELDS = [
  "id",
  "name",
  "values",
  "links",
  "files",
  "lookups",
  "formulas",
  "version",
] as const;
const ENTRY_FIELDS = Object.keys(baseEntrySchema.shape);

// Holds texts of several fields, unlike those of other lists.
const MAX_CURSOR_LENGTH = 8192;

export const baseEntryListQuerySchema = listQuery(
  ENTRY_FIELDS,
  BASE_ENTRY_CORE_FIELDS,
)
  .extend({
    cursor: z
      .string()
      .min(1)
      .max(MAX_CURSOR_LENGTH)
      .optional()
      .meta(cursorParam.meta()!),
    fields: names(
      (name) => ENTRY_FIELDS.includes(name) || isFieldName(name),
      `${ENTRY_FIELDS.join(", ")} or values.<fieldId>`,
    )
      .optional()
      .meta({
        description: `Comma separated list of fields to return: ${ENTRY_FIELDS.join(", ")}, or values.<fieldId> for single values instead of all. name always comes along, and links, files, lookups and formulas with the values. Default: ${BASE_ENTRY_CORE_FIELDS.join(", ")}.`,
      }),
    filter: filterParam,
    sort: sortParam,
    order: orderParam,
  })
  .refine(
    ({ sort, order }) =>
      (order?.split(",").length ?? 0) <= (sort?.split(",").length ?? 0),
    { path: ["order"], message: "More directions than fields in 'sort'." },
  );

/** What a checked sort and order name. */
export function baseEntrySort(sort = "", order = "") {
  const directions = order.split(",");
  return fieldIds(sort.split(",")).map((fieldId, n) => ({
    fieldId,
    descending: directions[n] === "desc",
  }));
}

/**
 * What a checked fields parameter names, with the values to read, all without fieldIds. Links, files and
 * lookups come along with values, which do not tell of what is hidden, and formulas with why one has none.
 */
export function baseEntryFields(requested: string | undefined) {
  const selected = selectFields(requested, BASE_ENTRY_CORE_FIELDS);
  const single = fieldIds(selected);
  const fields = ["name", ...selected.filter((name) => !isFieldName(name))];
  const linked = ["links", "files", "lookups", "formulas"];
  if (fields.includes("values")) return { fields: [...fields, ...linked] };
  if (single.length > 0) {
    return { fields: [...fields, "values", ...linked], fieldIds: single };
  }
  return linked.some((name) => fields.includes(name))
    ? { fields }
    : { fields, fieldIds: [] };
}

/** A cursor belongs to the table and the order it was made in. */
export const baseEntryCursorSchema = (
  tableId: string,
  sort: ReturnType<typeof baseEntrySort>,
) =>
  z.object({
    table: z.literal(tableId.toLowerCase()),
    order: z.literal(baseEntryOrder(sort)),
    keys: z.array(z.string().nullable()).length(sort.length),
    position: z.string(),
    id: z.uuid(),
    now: z.iso.datetime().optional(),
  });
export const baseEntryOrder = (sort: ReturnType<typeof baseEntrySort>) =>
  sort
    .map(({ fieldId, descending }) => `${descending ? "-" : ""}${fieldId}`)
    .join(",");

export const baseEntrySummaryQuerySchema = z
  .strictObject({
    filter: filterParam,
    groupBy: z
      .string()
      .refine(isFieldName, "Expected values.<fieldId>.")
      .optional()
      .meta({
        description:
          "Also count by the values of this field, as values.<fieldId> of any type but long_text, file and a lookup or a formula that is a list.",
      }),
    interval: z.enum(BASE_INTERVALS).optional().meta({
      description:
        "The periods to group a date or a time by, in UTC. Default day.",
    }),
    summarize: names(isFieldName, "values.<fieldId>", MAX_SUMMARY_FIELDS)
      .optional()
      .meta({
        description: `Comma separated list of up to ${MAX_SUMMARY_FIELDS} fields as values.<fieldId> whose values to summarize. Those of type number, date, created_at or updated_at, or of a lookup or a formula with such a value, have a smallest and a largest value, all others only the number of entries with a value.`,
      }),
    format: formatParam,
  })
  .refine(({ groupBy, interval }) => !interval || groupBy, {
    path: ["interval"],
    message: "Only together with 'groupBy'.",
  });

/** The query of a checked summary. */
export const baseEntrySummaryQuery = ({
  filter,
  groupBy,
  interval,
  summarize = "",
}: z.output<typeof baseEntrySummaryQuerySchema>) => ({
  filter,
  groupBy: groupBy ? { fieldId: fieldIds([groupBy])[0]!, interval } : undefined,
  fieldIds: fieldIds(summarize.split(",")),
});

const extreme = z.union([z.number(), z.string()]).nullable();
const summary = z
  .record(
    z.uuid(),
    z.object({
      filled: z.int().meta({
        description: "Number of entries with a value, also 0 or false.",
      }),
      sum: z
        .number()
        .nullable()
        .optional()
        .meta({ description: "Only of a number." }),
      average: z
        .number()
        .nullable()
        .optional()
        .meta({ description: "Only of a number." }),
      min: extreme.optional().meta({
        description: "Only of a number, a date or a time.",
      }),
      max: extreme.optional().meta({
        description: "Only of a number, a date or a time.",
      }),
      hidden: z.int().optional().meta({
        description:
          "Of a link or a lookup: number of links of the entries to what the account may not see. 1 for any number of links into a base in a personal area. The results lack what they lead to. Of a field of type file: number of its files that the account may not see. Of a formula that is not kept: number of entries whose result is not available to the account, which the results lack.",
      }),
    }),
  )
  .meta({
    description:
      "By fieldId, for each field of summarize. Empty values do not count, and without any other the results are null, which differs from 0. A date is YYYY-MM-DD, a time ISO 8601 in UTC.",
  });
const count = z.int().meta({ description: "Number of matching entries." });
const pendingEntries = z.int().optional().meta({
  description:
    "Number of entries of the table, and of those that its lookups read formulas from, whose formulas are still to be calculated again. The values of formulas are right all the same, but filters, orders, groups, summaries and lookups can be behind. Missing without any.",
});

const baseEntrySummarySchema = z.object({
  count,
  summary,
  groups: z
    .array(
      z.object({
        value: z.union([z.string(), z.number(), z.boolean()]).nullable().meta({
          description:
            "Text, option id, account id or the id of what a link leads to as string, number or boolean. A period is YYYY-MM-DD, YYYY-MM or YYYY. null: the entries without a value.",
        }),
        name: z.string().nullable().optional().meta({
          description:
            "Only for a link: name or title of what value is the id of.",
        }),
        count,
        summary,
      }),
    )
    .meta({
      description: `Empty without groupBy. Values that no matching entry has are left out. In the order that sort gives them, the group without a value last. An entry with several options or links counts in the group of each. At most ${MAX_GROUPS}.`,
    }),
  moreGroups: z.boolean().meta({
    description:
      "true: there are more groups than these. Narrow the filter or take a larger interval.",
  }),
  hidden: z.int().optional().meta({
    description:
      "Only with groupBy of a link or a lookup: number of links of the entries to what the account may not see, 1 for any number of links into a base in a personal area. The groups are formed as if there were none. With that of a formula that is not kept: number of entries whose result is not available to the account, which count as without a value.",
  }),
  pendingEntries,
});

const ENTRIES = "/api/v1/bases/{baseId}/tables/{tableId}/entries";

export const baseEntryQueryEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: ENTRIES,
    summary: "Entries of a table",
    description:
      "For everybody who may see the base. The filter may change from page to page, but a cursor belongs to its sort and order. An error in filter, sort or fields names the field it is about. Formulas that ask for the time get the same one on all pages when the filter or the sort names one that is not kept.",
    params: baseFieldTableParamsSchema,
    query: baseEntryListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(baseEntrySchema.partial().required({ name: true })),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
        pendingEntries,
      }),
    },
    errors: [422],
  },
  {
    method: "GET",
    path: `${ENTRIES}/summary`,
    summary: "Number, groups and summaries of the entries of a table",
    description:
      "For everybody who may see the base. Counts all entries that the list has with the same filter, in all and per value of a field, with sum, average, smallest and largest value of others.",
    params: baseFieldTableParamsSchema,
    query: baseEntrySummaryQuerySchema,
    responses: { 200: baseEntrySummarySchema },
    errors: [422],
  },
];
