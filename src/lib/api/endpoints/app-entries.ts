import { z } from "zod";
import {
  MAX_CHART_COLORS,
  MAX_CHART_GROUPS,
  MAX_CONDITIONS,
  MAX_NAMED_LINKS,
  MAX_LOOKUP_VALUES,
  MAX_SORT_FIELDS,
  MAX_GROUPS,
} from "@/lib/bases/rules";
import { baseFilterSchema } from "@/lib/bases/view-options";
import type { Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import { formatParam, listQuery } from "../query";
import { withLinkConditions } from "../task-ids";
import { appParamsSchema } from "./app-access";
import { fileContentQuerySchema } from "./dateien";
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
export const appEntryFileParamsSchema = appEntryParamsSchema.extend({
  fileId: z.uuid(),
});
export const appBlockEntryParamsSchema = appBlockParamsSchema.extend({
  entryId: z.uuid(),
});
export const appBlockFileParamsSchema = appBlockEntryParamsSchema.extend({
  fileId: z.uuid(),
});

export const appButtonRunParamsSchema = appBlockEntryParamsSchema.extend({
  runId: z.uuid(),
});
export const appPageButtonRunParamsSchema = appBlockParamsSchema.extend({
  runId: z.uuid(),
});

/** Always in the form of a saved view, and checked as far as that goes without a table. */
const filter = withLinkConditions(
  entryFilter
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
    }),
);
export const wantedText = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((text) => !text.includes("\0") && text.isWellFormed(), {
    message: "Holds characters that cannot be stored.",
  })
  .optional();
const q = wantedText.meta({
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

export const APP_ENTRY_FIELDS = ["id", "name", "values", "state"] as const;
export const appEntryListQuerySchema = listQuery(
  APP_ENTRY_FIELDS,
  APP_ENTRY_FIELDS,
)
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
const option = person.extend({
  color: z.string(),
  icon: z.string().optional(),
});
const file = z.object({
  id: z.uuid(),
  name: z.string(),
  contentType: z
    .string()
    .meta({ description: "Determined from the content of the file." }),
  size: z.int().meta({ description: "In bytes." }),
});
const single = z.union([z.string(), z.number(), z.boolean(), option, person]);
// The first one that fits is what an answer is checked by, and a file has all that a person has.
const value = z.union([file, single]);
const appEntrySchema = z.object({
  id: z.uuid(),
  name: z.string().nullable().meta({
    description:
      "As text, null when it is empty. The app fixes with each version which field it is.",
  }),
  values: z.record(z.uuid(), z.union([value, z.array(value)])).meta({
    description: `By fieldId for the fields that are shown here: text, number, boolean, a date as YYYY-MM-DD, a time as ISO 8601 in UTC, an option with its name and color, an account with its name, and of a multi_select, the list of a lookup or a formula with several values a list of these. A field of type file has a list of its files, only of those in the place of the base that everybody there sees and the virus scan has released. A link has the names of up to ${MAX_NAMED_LINKS} of what it leads to, the list of a lookup up to ${MAX_LOOKUP_VALUES} values. A field that is missing here is empty or not available to the account, also a formula with an error or one that takes too long.`,
  }),
  state: z.string().optional().meta({
    description:
      "Send it with a change of the entry in the same page or block. It stands for the values of the fields that the account can change there and is missing when there are none. Of a page only with a single entry.",
  }),
});
export const appEntryChangeSchema = z.strictObject({
  state: z
    .string()
    .min(1)
    .max(10_000)
    .meta({ description: "That of the entry which the change is based on." }),
  values: z
    .record(z.uuid(), valueField)
    .refine((values) => Object.keys(values).length > 0, "Name a field.")
    .meta({
      description:
        "New values by fieldId: text, date as YYYY-MM-DD, option id or account id as string, number, boolean, or a list of option ids. null empties a field, which differs from 0 and false, and is refused for a required one. Fields that are not named stay as they are.",
    }),
});
const changedEntrySchema = z.object({
  entry: appEntrySchema.nullable().meta({
    description:
      "As it is now. null: the page or view does not show it any more, as after a change that takes it out of the filter.",
  }),
});
const count = z.int().meta({ description: "Number of entries." });
const summary = z
  .record(z.uuid(), z.union([z.number(), z.string()]).nullable())
  .meta({
    description:
      "By fieldId what options.summaries of the view asks for: the number of entries with a value for count, else the sum, the average, the smallest or the largest one, null without any.",
  });
const groupValue = z
  .union([single, z.object({ name: z.string().nullable() })])
  .nullable()
  .meta({
    description:
      "As in values. A link has the name of what it leads to alone. A period is YYYY-MM-DD, YYYY-Www for a week of ISO 8601, YYYY-MM or YYYY. null: the entries without a value.",
  });
const viewSummarySchema = z.object({
  count,
  summary,
  groups: z
    .array(
      z.object({
        value: groupValue,
        count,
        summary,
      }),
    )
    .meta({
      description: `By options.group of the view, empty without one, the entries without a value last. Only groups with entries, but for a board whose columns are by a field that the account can change there: it has the one without a value and all options that can be chosen, in their order. An entry with several options or links counts in the group of each. At most ${MAX_GROUPS}.`,
    }),
  moreGroups: z
    .boolean()
    .meta({ description: "true: there are more groups than these." }),
});

const amount = z.number().nullable().meta({
  description:
    "What the chart draws: the number of entries, or the sum or average of the field, null without any value. It can be 0 or less.",
});
const chartPart = z.object({
  value: groupValue,
  combined: z.int().optional().meta({
    description:
      "Only of the rest, whose value is null: how many groups it has.",
  }),
  count,
  amount,
});
const appChartSchema = z.object({
  count,
  amount,
  groups: z
    .array(
      chartPart.extend({
        split: z.array(z.object({ count, amount })).optional().meta({
          description:
            "Only with chart.secondGroup: the entries of the part in each of secondGroups, in their order.",
        }),
      }),
    )
    .meta({
      description: `By options.group of the view, in the order of the values, behind them the entries without one and then the rest. Up to ${MAX_CHART_GROUPS} groups stand on their own, ${MAX_CHART_COLORS} of a ring: the latest periods, else those with the largest amounts. An entry with several options or links counts in the group of each, but once in the rest. Empty without a group and for the kind number.`,
    }),
  secondGroups: z.array(chartPart).meta({
    description: `What chart.secondGroup divides the entries into, over all groups and in the same way, with up to ${MAX_CHART_COLORS} on their own.`,
  }),
});

const PAGE = "/api/v1/apps/{appId}/pages/{pageId}/entries";
const BLOCK = "/api/v1/apps/{appId}/pages/{pageId}/blocks/{blockId}/entries";
const NONE =
  "404 for everything that shows the account no entries, such as an app without access and a page or block that is unknown or held back, always the same.";
const CONTENT =
  "Of a file in the values of the entry, in the version that everybody sees, also in parts with Range and If-Range. 404 for any other file, whether it exists or not, and for an entry that is not there for the account.";
const LIST =
  "Which entries these are, only the own ones where the app is made so, and which of their fields come with them is up to the published app. Without sort they are in the order of the view or else of the table. A cursor belongs to the account and to this request, with any limit.";
const CHANGE =
  "Needs access to edit in the app, 403 without it, in an archived, locked or restricted base too. Only fields that the open app marks as editable can be changed, any other is refused like one that does not exist. A person can only be set to the own account or to one that an entry shown here already has in the field. When others changed one of the same fields since the entry was read, nothing is changed and 409 state_conflict carries the entry as it is now, a change of other fields does not matter. A repeated request is answered with the entry as it is by then.";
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
    method: "PATCH",
    path: `${PAGE}/{entryId}`,
    summary: "Change an entry of a list in an app",
    description: `In the blocks of type field with editable. ${CHANGE} 404 for an entry that is not in the list for the account, whether it exists or not.`,
    params: appEntryParamsSchema,
    body: appEntryChangeSchema,
    responses: { 200: changedEntrySchema },
    errors: [409],
  },
  {
    method: "GET",
    path: BLOCK,
    summary: "Entries of a view in an app",
    description: `Of a block of type view, with the fields that it shows. A chart leads to no entries. ${LIST} ${NONE}`,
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
  {
    method: "PATCH",
    path: `${BLOCK}/{entryId}`,
    summary: "Change an entry of a view in an app",
    description: `In the fields that the block names in editable. ${CHANGE} 404 for an entry that the block does not show to the account, whether it exists or not.`,
    params: appBlockEntryParamsSchema,
    body: appEntryChangeSchema,
    responses: { 200: changedEntrySchema },
    errors: [409],
  },
  {
    method: "GET",
    path: "/api/v1/apps/{appId}/pages/{pageId}/blocks/{blockId}/chart",
    summary: "Numbers of a chart in an app",
    description: `Of the entries that a block with the presentation chart shows to the account. What is drawn is set by the view. filter and q take the fields that it draws. ${NONE}`,
    params: appBlockParamsSchema,
    query: appViewSummaryQuerySchema,
    responses: { 200: appChartSchema },
  },
  {
    method: "GET",
    path: `${PAGE}/{entryId}/files/{fileId}/content`,
    summary: "Download a file of an entry of a list in an app",
    description: CONTENT,
    params: appEntryFileParamsSchema,
    query: fileContentQuerySchema,
    responses: { 200: "binary" },
  },
  {
    method: "GET",
    path: `${BLOCK}/{entryId}/files/{fileId}/content`,
    summary: "Download a file of an entry of a view in an app",
    description: CONTENT,
    params: appBlockFileParamsSchema,
    query: fileContentQuerySchema,
    responses: { 200: "binary" },
  },
];
