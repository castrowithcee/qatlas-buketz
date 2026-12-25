import { z } from "zod";
import {
  MAX_CONDITIONS,
  MAX_NAMED_LINKS,
  MAX_LOOKUP_VALUES,
  MAX_SORT_FIELDS,
  MAX_GROUPS,
} from "@/lib/bases/rules";
import { baseFilterSchema } from "@/lib/bases/view-options";
import type { Endpoint } from "../contract";
import { formatParam, listQuery } from "../query";
import { appParamsSchema } from "./app-access";
import {
  entryCursorParam,
  entryFilter,
  fieldIds,
  isFieldName,
  names,
  orderParam,
  ordersWhatIsSorted,
  TOO_MANY_DIRECTIONS,
} from "./base-entry-query";

/** The entries that an app shows, for those who use it. Part of the area of the bases. */

/** Of a page or a block. Whatever is none is not found. */
const part = z.string().min(1).max(100);
export const appPageParamsSchema = appParamsSchema.extend({ pageId: part });
export const appBlockParamsSchema = appPageParamsSchema.extend({
  blockId: part,
});
export const appEntryParamsSchema = appPageParamsSchema.extend({
  entryId: z.uuid(),
});

/** Always in the form of a saved view, and checked as far as that goes without a table. */
const filter = entryFilter
  .transform((sent, ctx) => {
    const checked = baseFilterSchema.safeParse(
      Array.isArray(sent) ? { conditions: sent } : sent,
    );
    if (checked.success) return checked.data;
    for (const { message, path } of checked.error.issues) {
      ctx.addIssue({ code: "custom", message, path });
    }
    return z.NEVER;
  })
  .optional()
  .meta({
    description: `Only entries that meet it as well, in the two forms that the list of the entries of a table takes, with at most ${MAX_CONDITIONS} conditions. Only by fields that are shown here: any other is refused like one that does not exist. "ich" stands for the account. It never finds what the app holds back.`,
  });
const q = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((text) => !text.includes("\0") && text.isWellFormed(), {
    message: "Holds characters that cannot be stored.",
  })
  .optional()
  .meta({
    description:
      "Only entries with this text, regardless of case, in the name or in a shown field with a text.",
  });
const sort = names(
  (name) => name === "name" || isFieldName(name),
  "name or values.<fieldId>",
  MAX_SORT_FIELDS,
)
  .refine((text) => {
    const all = text.toLowerCase().split(",");
    return new Set(all).size === all.length;
  }, "A field is named twice.")
  .optional()
  .meta({
    description: `Comma separated list of up to ${MAX_SORT_FIELDS} fields that are shown here, as name or values.<fieldId>, in place of the order of the view. Values are ordered as in the list of the entries of a table.`,
  });

const ENTRY_FIELDS = ["id", "name", "values"] as const;
export const appEntryListQuerySchema = listQuery(ENTRY_FIELDS, ENTRY_FIELDS)
  .extend({ cursor: entryCursorParam, filter, q, sort, order: orderParam })
  .refine(ordersWhatIsSorted, {
    path: ["order"],
    message: TOO_MANY_DIRECTIONS,
  });
export const appViewSummaryQuerySchema = z.strictObject({
  filter,
  q,
  format: formatParam,
});

/** What a checked query asks for. */
export const appEntriesQuery = ({
  filter,
  q,
  sort,
  order = "",
}: Pick<
  z.output<typeof appEntryListQuerySchema>,
  "filter" | "q" | "sort" | "order"
>) => {
  const directions = order.split(",");
  return {
    filter,
    q,
    sort: sort?.split(",").map((name, n) => ({
      fieldId: fieldIds([name])[0] ?? name,
      descending: directions[n] === "desc",
    })),
  };
};

const person = z.object({ id: z.uuid(), name: z.string() });
const option = person.extend({ color: z.string() });
const value = z.union([z.string(), z.number(), z.boolean(), option, person]);
const appEntrySchema = z.object({
  id: z.uuid(),
  name: z.string().nullable().meta({
    description:
      "As text, null when it is empty. The app fixes with each version which field it is.",
  }),
  values: z.record(z.uuid(), z.union([value, z.array(value)])).meta({
    description: `By fieldId for the fields that are shown here: text, number, boolean, a date as YYYY-MM-DD, a time as ISO 8601 in UTC, an option with its name and color, an account with its name, and of a multi_select or the list of a lookup a list of these. A link has the names of up to ${MAX_NAMED_LINKS} of what it leads to, the list of a lookup up to ${MAX_LOOKUP_VALUES} values. A field that is missing here is empty or not available to the account.`,
  }),
});
const count = z.int().meta({ description: "Number of entries." });
const summary = z
  .record(z.uuid(), z.union([z.number(), z.string()]).nullable())
  .meta({
    description:
      "By fieldId what options.summaries of the view asks for: the number of entries with a value for count, else the sum, the average, the smallest or the largest one, null without any.",
  });
const viewSummarySchema = z.object({
  count,
  summary,
  groups: z
    .array(
      z.object({
        value: z
          .union([value, z.object({ name: z.string().nullable() })])
          .nullable()
          .meta({
            description:
              "As in values. A link has the name of what it leads to alone. A period is YYYY-MM-DD, YYYY-Www for a week of ISO 8601, YYYY-MM or YYYY. null: the entries without a value, which come last.",
          }),
        count,
        summary,
      }),
    )
    .meta({
      description: `By options.group of the view, empty without one. A board has all options of its field that can be chosen, which are its columns, also without entries. An entry with several options or links counts in the group of each. At most ${MAX_GROUPS}.`,
    }),
  moreGroups: z
    .boolean()
    .meta({ description: "true: there are more groups than these." }),
});

const PAGE = "/api/v1/apps/{appId}/pages/{pageId}/entries";
const BLOCK = "/api/v1/apps/{appId}/pages/{pageId}/blocks/{blockId}/entries";
const NONE =
  "404 for everything that shows the account no entries, such as an app without access and a page or block that is unknown or held back, always the same.";
const LIST =
  "Which entries these are, only the own ones where the app is made so, and which of their fields come with them is up to the published app. Without sort they are in the order of the view or else of the table. A cursor belongs to the account and to this request, with any limit.";
const listAnswer = {
  200: z.object({
    data: z.array(appEntrySchema.partial()),
    nextCursor: z.string().nullable().meta({
      description: "Cursor of the next page, null on the last page.",
    }),
  }),
};

export const appEntryEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: PAGE,
    summary: "Entries of a list in an app",
    description: `Of a page of kind list, each with its name and the value of subtitleFieldId. ${LIST} ${NONE}`,
    params: appPageParamsSchema,
    query: appEntryListQuerySchema,
    responses: listAnswer,
  },
  {
    method: "GET",
    path: `${PAGE}/{entryId}`,
    summary: "One entry of a list in an app",
    description:
      "With the values of all blocks of the page that are about the chosen entry. 404 for an entry that is not in the list for the account, whether it exists or not.",
    params: appEntryParamsSchema,
    responses: { 200: appEntrySchema },
  },
  {
    method: "GET",
    path: BLOCK,
    summary: "Entries of a view in an app",
    description: `Of a block of type view, with the fields that it shows. ${LIST} ${NONE}`,
    params: appBlockParamsSchema,
    query: appEntryListQuerySchema,
    responses: listAnswer,
  },
  {
    method: "GET",
    path: `${BLOCK}/summary`,
    summary: "Number, groups and summaries of a view in an app",
    description: `Of the entries that the block shows to the account. What is summarized and what the groups are is set by the view. ${NONE}`,
    params: appBlockParamsSchema,
    query: appViewSummaryQuerySchema,
    responses: { 200: viewSummarySchema },
  },
];
