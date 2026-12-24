import { z } from "zod";
import {
  BASE_DESCRIPTION_MAX_LENGTH,
  LOOKUP_AGGREGATIONS,
} from "@/lib/bases/rules";
import { COLORS } from "@/lib/catalogs/rules";
import { BASE_FIELD_TYPES } from "@/lib/fields/value";
import { versionField, type Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import { listQuery } from "../query";

/** The fields of a table of a base and their options, part of the area of the bases. */

const name = z
  .string()
  .meta({ description: "1 to 100 characters after trimming." });
const description = z.string().meta({
  description: `Plain text, at most ${BASE_DESCRIPTION_MAX_LENGTH} characters after trimming.`,
});
const type = z.enum(BASE_FIELD_TYPES);
const color = z
  .enum(COLORS)
  .meta({ description: "A named color, its look depends on the theme." });
const currency = z
  .string()
  .regex(/^[A-Z]{3}$/)
  .meta({ description: "ISO 4217 code." });
export const numberFormatSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.enum(["plain", "percent"]) }),
    z.strictObject({
      kind: z.literal("currency"),
      currency,
    }),
  ])
  .meta({ description: "How a number is shown. Only for type number." });
const multiple = z.boolean().meta({
  description: "Whether an entry takes several links in this field, or one.",
});
const newLink = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("entry"),
      tableId: z.uuid().meta({
        description:
          "The table whose entries are linked: this one, another one of the base or one of another base of the workspace that the account may see.",
      }),
      multiple: multiple.default(true),
      otherSide: z
        .strictObject({ name, multiple: multiple.default(true) })
        .optional()
        .meta({
          description:
            "Also adds a field of type link to that table. Both show the same links and change them for both. Needs the permission to manage its base.",
        }),
    }),
    z.strictObject({
      kind: z.enum(["task", "project", "page"]),
      multiple: multiple.default(true),
    }),
  ])
  .meta({
    description:
      "Needed for type link, and only there. kind is what the field links to: entries of a table, or tasks, projects or pages of the workspace.",
  });
const link = z
  .object({
    kind: z.enum(["entry", "task", "project", "page"]).meta({
      description: "What the values of the field are ids of.",
    }),
    multiple,
    target: z
      .object({
        baseId: z.uuid(),
        tableId: z.uuid(),
        fieldId: z.uuid().nullable().meta({
          description: "The field of the other side, null without one.",
        }),
      })
      .nullable()
      .meta({
        description:
          "Of kind entry the table whose entries are linked. null: the account may not see it. Always null for every other kind. Read the field again when the changes tell that access to a base came or went.",
      }),
  })
  .nullable()
  .meta({ description: "Only for type link, null for every other." });
const linkFieldId = z.uuid().meta({
  description: "The field of type link of this table that it reads through.",
});
const newLookup = z
  .discriminatedUnion("aggregation", [
    z.strictObject({ linkFieldId, aggregation: z.literal("count") }),
    z.strictObject({
      linkFieldId,
      aggregation: z.enum(LOOKUP_AGGREGATIONS).exclude(["count"]),
      fieldId: z.uuid().meta({
        description: "The field of the linked table whose values it reads.",
      }),
    }),
  ])
  .meta({
    description:
      "Needed for type lookup, and only there. count is the number of what is linked, of any kind. The others read a field of linked entries: sum and average a number, min and max a number, a date or a time, list every value of any field but a link or another lookup. Fixed once created.",
  });
const lookup = z
  .object({
    linkFieldId,
    aggregation: z.enum(LOOKUP_AGGREGATIONS).nullable().meta({
      description:
        "null: the account may not see what it reads. Its value is then empty at every entry.",
    }),
    target: z
      .object({
        baseId: z.uuid(),
        tableId: z.uuid(),
        fieldId: z.uuid(),
        type: type.meta({
          description:
            "The type of the values, but the sum and the average are numbers as well.",
        }),
      })
      .nullable()
      .meta({
        description:
          "The field it reads. null for count, and when the account may not see it.",
      }),
  })
  .nullable()
  .meta({ description: "Only for type lookup, null for every other." });
const defaultValue = valueField.meta({
  description:
    "As the type of the field demands: text, date as YYYY-MM-DD, option id or account id as string, number, boolean, or a list of option ids. null is no default, which differs from 0 and false. Skipped when it is no longer valid.",
});
const after = z.uuid().nullable().optional();
const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});
const listSchema = (entry: z.ZodObject) =>
  z.object({ data: z.array(entry.partial()), nextCursor });

export const baseFieldSchema = z.object({
  id: z.uuid(),
  tableId: z.uuid(),
  name: z.string(),
  description: z
    .string()
    .meta({ description: "Plain text, empty without one." }),
  type,
  format: numberFormatSchema.nullable(),
  link,
  lookup,
  required: z.boolean().meta({
    description:
      "An entry cannot be created without a value and the value cannot be emptied.",
  }),
  defaultValue,
  version: z.int().meta({ description: "Needed to change the field." }),
});
export const BASE_FIELD_CORE_FIELDS = ["id", "name", "type"] as const;
export const baseFieldListQuerySchema = listQuery(
  Object.keys(baseFieldSchema.shape),
  BASE_FIELD_CORE_FIELDS,
);
export const baseFieldCursorSchema = z.object({
  position: z.string().regex(/^-?\d+(\.\d+)?$/),
  id: z.uuid(),
});
export const baseFieldCreationSchema = z.strictObject({
  name,
  description: description.default(""),
  type,
  format: numberFormatSchema.optional(),
  link: newLink.optional(),
  lookup: newLookup.optional(),
  required: z.boolean().default(false),
  defaultValue: defaultValue.default(null),
});
export const baseFieldTableParamsSchema = z.object({
  baseId: z.uuid(),
  tableId: z.uuid(),
});
export const baseFieldParamsSchema = baseFieldTableParamsSchema.extend({
  fieldId: z.uuid(),
});
const isChange = (change: object) =>
  Object.entries(change).some(
    ([key, value]) => key !== "version" && value !== undefined,
  );
const NO_CHANGE = "Send at least one change besides 'version'.";
export const baseFieldChangeSchema = z
  .strictObject({
    version: versionField,
    name: name.optional(),
    description: description.optional(),
    format: numberFormatSchema.optional(),
    link: z.strictObject({ multiple }).optional().meta({
      description:
        "Only for type link. With multiple false the answer is 409 several_links as long as entries have more than one link in the field, with their number in the message. Links that the account may not see and those to something in the trash count as well.",
    }),
    required: z.boolean().optional(),
    defaultValue: defaultValue.optional(),
    after: after.meta({
      description:
        "Another field of this table to stand directly behind, null for the front.",
    }),
  })
  .refine(isChange, NO_CHANGE);

export const baseFieldOptionSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  color,
  active: z.boolean().meta({
    description:
      "An inactive option stays readable in existing values, but cannot be chosen anymore.",
  }),
  version: z.int().meta({ description: "Needed to change the option." }),
});
export const BASE_FIELD_OPTION_CORE_FIELDS = [
  "id",
  "name",
  "color",
  "active",
] as const;
export const baseFieldOptionListQuerySchema = listQuery(
  Object.keys(baseFieldOptionSchema.shape),
  BASE_FIELD_OPTION_CORE_FIELDS,
);
export const baseFieldOptionCreationSchema = z.strictObject({
  name,
  color: color.default("gray"),
});
export const baseFieldOptionParamsSchema = baseFieldParamsSchema.extend({
  optionId: z.uuid(),
});
export const baseFieldOptionChangeSchema = z
  .strictObject({
    version: versionField,
    name: name.optional(),
    color: color.optional(),
    active: z.boolean().optional(),
    after: after.meta({
      description:
        "Another option of this field to stand directly behind, null for the front.",
    }),
  })
  .refine(isChange, NO_CHANGE);

const FIELDS = "/api/v1/bases/{baseId}/tables/{tableId}/fields";
const FIELD = `${FIELDS}/{fieldId}`;
const OPTIONS = `${FIELD}/options`;
const OPTION = `${OPTIONS}/{optionId}`;
const RULE =
  "Needs the permission to manage the base. An archived base answers 409 base_archived.";
const fields = () =>
  import("@/app/api/v1/bases/[baseId]/tables/[tableId]/fields/route");
const field = () =>
  import("@/app/api/v1/bases/[baseId]/tables/[tableId]/fields/[fieldId]/route");
const options = () =>
  import("@/app/api/v1/bases/[baseId]/tables/[tableId]/fields/[fieldId]/options/route");
const option = () =>
  import("@/app/api/v1/bases/[baseId]/tables/[tableId]/fields/[fieldId]/options/[optionId]/route");

export const baseFieldEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: FIELDS,
    summary: "The fields of a table",
    description:
      "For everybody who may see the base, in their order, paged with limit and cursor. The first one is the name of an entry. Without fields only id, name and type are returned.",
    params: baseFieldTableParamsSchema,
    query: baseFieldListQuerySchema,
    responses: { 200: listSchema(baseFieldSchema) },
  },
  {
    method: "POST",
    path: FIELDS,
    summary: "Create a field",
    description: `${RULE} The field stands behind all others and keeps its type. Types created_at, updated_at, created_by and updated_by are filled by the entry, type lookup by what the entry is linked with whenever it is read: they take neither required nor defaultValue, 400 computed_type, and neither does type link, 400 link_type. Of a table in link that the account may not see it learns the same as of one that does not exist: 400 unknown_target, and in lookup 400 unknown_target_field.`,
    params: baseFieldTableParamsSchema,
    body: baseFieldCreationSchema,
    responses: { 201: baseFieldSchema },
    errors: [409],
    batch: async () => (await fields()).POST,
  },
  {
    method: "GET",
    path: FIELD,
    summary: "One field",
    description: "For everybody who may see the base.",
    params: baseFieldParamsSchema,
    responses: { 200: baseFieldSchema },
  },
  {
    method: "PATCH",
    path: FIELD,
    summary: "Change a field",
    description: `${RULE} Changes name, description, format, required, default, order or how many entries a link takes, never the type, what a link leads to or what a lookup reads. The first field has type text, url, email, number, date or single_select, otherwise 400 invalid_first_field. Returns it with its version.`,
    params: baseFieldParamsSchema,
    body: baseFieldChangeSchema,
    responses: { 200: baseFieldSchema },
    versioned: true,
    batch: async () => (await field()).PATCH,
  },
  {
    method: "GET",
    path: OPTIONS,
    summary: "The options of a field",
    description:
      "For everybody who may see the base, inactive ones included, in their order, paged with limit and cursor.",
    params: baseFieldParamsSchema,
    query: baseFieldOptionListQuerySchema,
    responses: { 200: listSchema(baseFieldOptionSchema) },
  },
  {
    method: "POST",
    path: OPTIONS,
    summary: "Create an option",
    description: `${RULE} Only a field of type single_select or multi_select has options, otherwise 409 no_options.`,
    params: baseFieldParamsSchema,
    body: baseFieldOptionCreationSchema,
    responses: { 201: baseFieldOptionSchema },
    errors: [409],
    batch: async () => (await options()).POST,
  },
  {
    method: "PATCH",
    path: OPTION,
    summary: "Change an option",
    description: `${RULE} Renames, recolors, moves or (de)activates it. Returns it with its version.`,
    params: baseFieldOptionParamsSchema,
    body: baseFieldOptionChangeSchema,
    responses: { 200: baseFieldOptionSchema },
    versioned: true,
    batch: async () => (await option()).PATCH,
  },
];
