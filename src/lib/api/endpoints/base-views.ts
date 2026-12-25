import { z } from "zod";
import { BASE_VIEW_PRESENTATIONS } from "@/lib/bases/rules";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import { VIEW_NAME_MAX_LENGTH } from "@/lib/views/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { baseFieldTableParamsSchema } from "./base-fields";

/** Saved views of the tables of a base, part of the area of the bases. */

const presentation = z.enum(BASE_VIEW_PRESENTATIONS);
const options = baseViewOptionsSchema.meta({
  description:
    'What the view shows, with every field by its id. filter has the form with match of the filter of the entries, in which "ich" as the value of a person means whoever opens the view. sort is an ordered list, group a field with the interval of a date or a time, fields the columns beside the name (null for all, two of them on the cards of a gallery or a board), widths the widths of columns in pixels at the default text size, summaries what the last line tells of a column: count is the number of entries with a value. imageField is the field of the type file whose first image the cards of a gallery or a board show, left out for the first such field in a gallery and for no image on a board, and cardSize the size of the cards of a gallery, left out for medium. A board needs a group by a field of the type single_select or person. chart is what a view with the presentation chart draws, of the entries that the filter finds: kind is column, bar, line, ring or number, value the number of entries as {"summary": "count"} or the sum or the average of a number as {"summary": "sum", "fieldId": "<fieldId>"}. Its parts are the groups of group, and secondGroup, in the same form, divides those of a column, a bar or a line. A number has neither, a ring only the first. Example: {"group": {"fieldId": "<fieldId>", "interval": "week"}, "chart": {"kind": "column", "value": {"summary": "sum", "fieldId": "<fieldId>"}, "secondGroup": {"fieldId": "<fieldId>"}}}. Without chart it counts the entries as columns, and without group these are by the first field of the type single_select or person, else by month. The summary of the entries tells the numbers. Left out parts are the default.',
});
const name = z.string().meta({
  description: `1 to ${VIEW_NAME_MAX_LENGTH} characters after trimming, in one line.`,
});

const baseViewSchema = z.object({
  id: z.uuid(),
  baseId: z.uuid(),
  tableId: z.uuid(),
  name: z.string(),
  shared: z.boolean(),
  own: z.boolean().meta({ description: "Created by this account." }),
  canChange: z.boolean(),
  presentation,
  options,
  version: z
    .int()
    .meta({ description: "Needed to change or remove the view." }),
});
const resolvedBaseViewSchema = baseViewSchema.extend({
  resolved: z.object({
    options,
    ignored: z
      .array(
        z.object({
          key: z.enum([
            "filter",
            "sort",
            "group",
            "fields",
            "widths",
            "summaries",
            "imageField",
            "chartValue",
            "secondGroup",
          ]),
          fieldId: z.string().nullable(),
          value: z.union([z.string(), z.number(), z.boolean()]).optional(),
        }),
      )
      .meta({
        description:
          "Parts of the view the table no longer offers, by the field they are about, and value for a single value of a condition. They are left out of resolved. A board whose view has no group is named with the key group and null as fieldId. chartValue and secondGroup are those of chart, which counts the entries without its value.",
      }),
  }),
});

export const BASE_VIEW_CORE_FIELDS = [
  "id",
  "name",
  "shared",
  "version",
] as const;
export const baseViewListQuerySchema = listQuery(
  [
    ...BASE_VIEW_CORE_FIELDS,
    "baseId",
    "tableId",
    "own",
    "canChange",
    "presentation",
    "options",
  ],
  BASE_VIEW_CORE_FIELDS,
);
export const baseViewParamsSchema = baseFieldTableParamsSchema.extend({
  viewId: z.uuid(),
});
export const baseViewCreationSchema = z.strictObject({
  name,
  presentation,
  options,
});
export const baseViewChangeSchema = z
  .strictObject({
    version: versionField,
    name: name.optional(),
    presentation: presentation.optional(),
    options: options.optional(),
    after: z.uuid().nullable().optional().meta({
      description:
        "Moves the view directly behind this one, null moves it to the front.",
    }),
    shared: z.boolean().optional().meta({
      description:
        "Shares the view with everybody who sees the base, or takes that back.",
    }),
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) => key !== "version" && value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  );

const VIEWS = "/api/v1/bases/{baseId}/tables/{tableId}/views";
const VIEW = `${VIEWS}/{viewId}`;
const CHANGE_RIGHTS =
  "A personal view is only its author's, a shared one is changed by its author and by whoever may manage the base.";

export const baseViewEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: VIEWS,
    summary: "The saved views of a table",
    description:
      "The personal views of this account and the shared ones, in their order.",
    params: baseFieldTableParamsSchema,
    query: baseViewListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(baseViewSchema.partial()),
        nextCursor: z.string().nullable(),
      }),
    },
  },
  {
    method: "POST",
    path: VIEWS,
    summary: "Save a view of a table",
    description:
      "For everybody who sees the base. The view is personal and comes last.",
    params: baseFieldTableParamsSchema,
    body: baseViewCreationSchema,
    responses: { 201: baseViewSchema },
  },
  {
    method: "GET",
    path: VIEW,
    summary: "A saved view of a table as it opens for this account",
    description:
      "The stored view and, in resolved, the parts of it that still apply.",
    params: baseViewParamsSchema,
    responses: { 200: resolvedBaseViewSchema },
  },
  {
    method: "PATCH",
    path: VIEW,
    summary: "Rename, change, move, share or unshare a view of a table",
    description: `${CHANGE_RIGHTS} Sharing also needs the permission to edit in the base. A view that somebody else stops sharing is personal to its author again.`,
    params: baseViewParamsSchema,
    body: baseViewChangeSchema,
    responses: { 200: baseViewSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: VIEW,
    summary: "Delete a view of a table",
    description: `${CHANGE_RIGHTS} Needs the version in If-Match.`,
    params: baseViewParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
];
