import { BASE_NOT_PROTECTED } from "./base-protection";
import { z } from "zod";
import {
  BASE_DESCRIPTION_MAX_LENGTH,
  LOOKUP_AGGREGATIONS,
  MAX_FIELD_OPTIONS,
} from "@/lib/bases/rules";
import { COLORS } from "@/lib/catalogs/rules";
import {
  BASE_CONVERSIONS,
  PREVIEW_OPTION_NAMES,
} from "@/lib/fields/conversion-rules";
import { BASE_FIELD_TYPES } from "@/lib/fields/value";
import { MAX_FORMULA_LENGTH } from "@/lib/formulas/limits";
import { formulaErrorSchema, versionField, type Endpoint } from "../contract";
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
const optionIcon = z.string().nullable().meta({
  description:
    "Name of an icon in the library of Qatlas One, a selection of Lucide, null for none.",
});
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
  .meta({
    description:
      "How a number is shown. Only for type number, and for a formula that results in a number or a list of numbers.",
  });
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
          "Of kind entry the table whose entries are linked. null: the account may not see it, or it is deleted. Always null for every other kind. Read the field again when the changes tell that access to a base came or went.",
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
      "Needed for type lookup, and only there. count is the number of what is linked, of any kind. The others read a field of linked entries: sum and average a number, min and max a number, a date or a time, list every value of any field but a link, one of type file or another lookup. Of a formula the type of its values counts, and only one can be read that depends on nothing but its own entry, otherwise 400 unstored_formula. Fixed once created.",
  });
const scalarResults = [
  z.object({ kind: z.enum(["text", "boolean"]) }),
  z.object({ kind: z.literal("number"), format: numberFormatSchema }),
  z.object({
    kind: z.literal("date"),
    time: z.boolean().meta({
      description: "Whether it is a time instead of a calendar day.",
    }),
  }),
] as const;
const formulaResult = z.discriminatedUnion("kind", [
  ...scalarResults,
  z.object({
    kind: z.literal("list"),
    of: z.discriminatedUnion("kind", [...scalarResults]),
  }),
]);
const lookup = z
  .object({
    linkFieldId,
    aggregation: z.enum(LOOKUP_AGGREGATIONS).nullable().meta({
      description:
        "null: the account may not see what it reads, or that is deleted. Its value is then empty at every entry.",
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
        result: formulaResult.nullable().meta({
          description:
            "Of a formula the type of its values, null for every other field.",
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
const formulaText = z.string().meta({
  description: `At most ${MAX_FORMULA_LENGTH} characters. Fields stand in braces by their name as in {Price} * {Amount}, behind a link with a dot as in {Supplier.Region}, or by their id as in {#id}.`,
});
const formulaInput = z
  .union([
    formulaText,
    z.strictObject({
      stored: z.string().meta({
        description:
          "As stored of the field tells it, with {#id} for every field.",
      }),
    }),
  ])
  .meta({
    description:
      "The text of a formula with the names of the fields, or as it is stored.",
  });
export const dependentFieldSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  tableId: z.uuid(),
  tableName: z.string(),
  baseId: z.uuid(),
  baseName: z.string(),
});
const dependentFields = z.array(dependentFieldSchema);
const formula = z
  .object({
    text: z.string().nullable().meta({
      description:
        "With the names of the fields as they are now, by id where a name is not clear. Saving it again changes nothing.",
    }),
    stored: z.string().nullable().meta({
      description: "The same with {#id} for every field.",
    }),
    result: formulaResult.nullable().meta({
      description:
        "The type of its values as calculated. The format of the field goes before the one in it.",
    }),
    kept: z.boolean().meta({
      description:
        "Whether the entries keep its values, which they do when it reads nothing but fields of its own entry. All others are calculated whenever they are read, with the rights of the account, which takes longer when the entries are filtered, sorted, grouped or summarized by it. false as well when it depends on something that the account may not see.",
    }),
  })
  .nullable()
  .meta({
    description:
      "Only for type formula, null for every other. text, stored and result are null when it depends on something that the account may not see, and result alone when that is deleted.",
  });
const defaultValue = valueField.meta({
  description:
    "As the type of the field demands: text, date as YYYY-MM-DD, option id or account id as string, number, boolean, or a list of option ids. null is no default, which differs from 0 and false. Skipped when it is no longer valid.",
});
const label = z.string().meta({
  description: "Only for type button: 1 to 50 characters after trimming.",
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
  format: numberFormatSchema.nullable().meta({
    description:
      "How a number is shown. null for every type but number and formula. Of a formula null is the format in its result, and another one takes the place of that, also for formulas and lookups that read the field.",
  }),
  link,
  lookup,
  formula,
  label: z.string().nullable().meta({
    description: "The label of a button, null for every other type.",
  }),
  usable: z.boolean().nullable().meta({
    description:
      "Only for type button, null for every other: whether pressing it does something now. false without a rule, with one that is off or rests or cannot act. Nothing else is told of the rule.",
  }),
  required: z.boolean().meta({
    description:
      "An entry cannot be created without a value and the value cannot be emptied.",
  }),
  defaultValue,
  conversion: z
    .object({
      from: type.meta({ description: "The former type." }),
      status: z.enum(["running", "blocked"]).meta({
        description:
          "blocked: only values are left that would be lost although nobody confirmed that. Write these entries, then it goes on.",
      }),
      total: z.int().meta({
        description:
          "Entries that had a value when it began, those in the trash included.",
      }),
      done: z.int().meta({ description: "Those of them that are done." }),
    })
    .nullable()
    .meta({
      description:
        "While its values, or those that a lookup reads, are converted to its type. Until it is null again, entries whose value still has the former type have none, and filters, orders, groups and summaries leave it out.",
    }),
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
  format: numberFormatSchema.nullable().optional(),
  link: newLink.optional(),
  lookup: newLookup.optional(),
  formula: formulaInput.optional().meta({
    description:
      "Needed for type formula, and only there. The text with the names of the fields, or as it is stored.",
  }),
  label: label.optional().meta({
    description:
      "Only for type button: 1 to 50 characters after trimming, without it the name of the field, shortened.",
  }),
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
    format: numberFormatSchema.nullable().optional().meta({
      description:
        "null only for type formula, for the format it is calculated with. A formula that no longer results in numbers needs null in the same request, otherwise 400 unfit_format.",
    }),
    link: z.strictObject({ multiple }).optional().meta({
      description:
        "Only for type link. With multiple false the answer is 409 several_links as long as entries have more than one link in the field, with their number in the message. Links that the account may not see and those to something in the trash count as well.",
    }),
    formula: formulaInput.optional().meta({
      description:
        "Only for type formula. Takes the place of the whole formula, also of one whose text the account may not see. 409 formula_in_use when another formula or a lookup reads the field and would no longer work, with those fields in the message.",
    }),
    label: label.optional(),
    required: z.boolean().optional(),
    defaultValue: defaultValue.optional(),
    after: after.meta({
      description:
        "Another field of this table to stand directly behind, null for the front.",
    }),
  })
  .refine(isChange, NO_CHANGE);

export const baseFormulaCheckSchema = z.strictObject({
  formula: formulaInput,
  format: numberFormatSchema.nullable().optional().meta({
    description:
      "The format the field would get. Without it that of the field named.",
  }),
  fieldId: z.uuid().nullable().default(null).meta({
    description:
      "The field of type formula whose formula it would take the place of, null for a new field.",
  }),
  entryId: z.uuid().nullable().default(null).meta({
    description: "An entry of the table to calculate it for, null for none.",
  }),
});
export const baseFormulaCheckedSchema = z.object({
  valid: z.boolean().meta({ description: "Whether it could be saved." }),
  errors: z.array(formulaErrorSchema),
  inUse: z
    .object({
      fields: dependentFields,
      hidden: z.int().meta({
        description: "How many more there are that the account may not see.",
      }),
    })
    .nullable()
    .meta({
      description:
        "Formulas and lookups that read the field and would no longer work, null without any.",
    }),
  result: formulaResult.nullable().meta({
    description:
      "The type of its values. null when it is not valid or depends on something that the account may not see.",
  }),
  preview: z
    .object({
      status: z.enum(["value", "empty", "error", "unavailable"]).meta({
        description:
          "As for the field of an entry. unavailable: it depends on something that the account may not see or that is gone.",
      }),
      value: z
        .union([
          z.string(),
          z.number(),
          z.boolean(),
          z.array(z.union([z.string(), z.number(), z.boolean()])),
        ])
        .optional()
        .meta({ description: "Only of a value, as the entry would have it." }),
      code: z.string().optional().meta({
        description: "Only of an error, such as division_by_zero.",
      }),
      message: z
        .string()
        .optional()
        .meta({ description: "Only of an error, a German sentence." }),
    })
    .nullable()
    .meta({
      description:
        "What it results in at the entry of entryId, null without one and when it is not valid.",
    }),
});

export const baseFormulaUseSchema = dependentFields.element;
export const BASE_FORMULA_USE_CORE_FIELDS = ["id", "name", "tableId"] as const;
export const baseFormulaUseListQuerySchema = listQuery(
  Object.keys(baseFormulaUseSchema.shape),
  BASE_FORMULA_USE_CORE_FIELDS,
);
export const baseFormulaUseCursorSchema = z.object({ id: z.uuid() });

export const baseFieldOptionSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  color,
  icon: optionIcon,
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
  "icon",
  "active",
] as const;
export const baseFieldOptionListQuerySchema = listQuery(
  Object.keys(baseFieldOptionSchema.shape),
  BASE_FIELD_OPTION_CORE_FIELDS,
);
export const baseFieldOptionCreationSchema = z.strictObject({
  name,
  color: color.default("gray"),
  icon: optionIcon.optional(),
});
export const baseFieldOptionParamsSchema = baseFieldParamsSchema.extend({
  optionId: z.uuid(),
});
export const baseFieldOptionChangeSchema = z
  .strictObject({
    version: versionField,
    name: name.optional(),
    color: color.optional(),
    icon: optionIcon.optional(),
    active: z.boolean().optional(),
    after: after.meta({
      description:
        "Another option of this field to stand directly behind, null for the front.",
    }),
  })
  .refine(isChange, NO_CHANGE);

const convertedType = type.meta({ description: "The new type." });
export const baseConversionQuerySchema = z.strictObject({
  type: convertedType,
});
const countField = (description: string) =>
  z.int().min(0).meta({ description });
const conversionOptions = z.object({
  total: countField("All of them."),
  names: z.array(z.string()).meta({
    description: `The first ${PREVIEW_OPTION_NAMES}. Untrusted content.`,
  }),
});
const hiddenField = countField(
  "How many more there are that the account may not see.",
);
export const baseConversionPreviewSchema = z.object({
  type: convertedType,
  state: z.string().meta({
    description:
      "Opaque. The conversion demands it. Changes with the field, its options and the formulas that read it, but not with values.",
  }),
  values: z.object({
    total: countField("All values of the field."),
    unchanged: countField("Those that read the same afterwards."),
    changed: countField("Those that read differently, such as 1.5 for 1,50."),
    notConvertible: countField(
      "Those that would be lost. The conversion demands this number.",
    ),
    trashed: countField("Part of total at entries in the trash."),
    trashedNotConvertible: countField("Part of both."),
  }),
  changes: z
    .array(z.object({ text: z.string(), newText: z.string() }))
    .meta({ description: "Examples of what changes. Untrusted content." }),
  losses: z
    .array(
      z.object({
        id: z.uuid().meta({ description: "Of the entry." }),
        name: z.string().nullable(),
        text: z.string(),
      }),
    )
    .meta({
      description:
        "Examples of values that would be lost, none of them in the trash. Untrusted content.",
    }),
  newOptions: conversionOptions.extend({
    trashedOnly: countField(
      "Part of total that only values in the trash are named after. Whoever sees the field will see these names.",
    ),
  }),
  reactivatedOptions: conversionOptions.meta({
    description:
      "Inactive options of an earlier type that would be chosen again.",
  }),
  deactivatedOptions: countField("Options that cannot be chosen anymore."),
  defaultValue: z
    .object({
      text: z.string(),
      newText: z.string().nullable().meta({
        description: "null: not convertible, the default is removed.",
      }),
    })
    .nullable(),
  formulas: z.object({ fields: dependentFields, hidden: hiddenField }).meta({
    description:
      "Formulas and lookups that would no longer be available, in this base and in others.",
  }),
  views: z
    .object({
      items: z.array(
        z.object({
          id: z.uuid(),
          name: z.string(),
          baseId: z.uuid(),
          tableId: z.uuid(),
          shared: z.boolean(),
          parts: z.array(
            z.object({
              key: z.enum([
                "filter",
                "sort",
                "group",
                "summaries",
                "chartValue",
                "secondGroup",
              ]),
              fieldId: z.uuid(),
              value: z
                .union([z.string(), z.number(), z.boolean()])
                .optional()
                .meta({
                  description:
                    "Of a filter the single value it lacks, of a summary and the value of a chart what it is.",
                }),
            }),
          ),
        }),
      ),
      hidden: countField("Personal views of others."),
    })
    .meta({
      description:
        "Saved views that would leave out parts of what they show. They stay as they are.",
    }),
});
export const baseConversionSchema = z.strictObject({
  type: convertedType,
  state: z
    .string()
    .min(1)
    .max(200)
    .meta({ description: "state of the preview with this type." }),
  emptied: z.int().min(0).optional().meta({
    description:
      "Confirms the loss: values.notConvertible of the preview. Can be left out when that is 0.",
  }),
});

const FIELDS = "/api/v1/bases/{baseId}/tables/{tableId}/fields";
const FIELD = `${FIELDS}/{fieldId}`;
const OPTIONS = `${FIELD}/options`;
const OPTION = `${OPTIONS}/{optionId}`;
/** Values by src/lib/fields/conversion-rules.ts, which the custom fields of tasks explain. */
const CONVERSION_PAIRS = BASE_FIELD_TYPES.filter(
  (from) => BASE_CONVERSIONS[from].length > 0,
)
  .map((from) => `${from} to ${BASE_CONVERSIONS[from].join(", ")}`)
  .join("; ");
const RULE = `Needs the permission to manage the base. An archived base answers 409 base_archived. ${BASE_NOT_PROTECTED}`;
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
    description: `${RULE} The field stands behind all others. Types created_at, updated_at, created_by and updated_by are filled by the entry, type lookup by what the entry is linked with whenever it is read, type formula by calculating it: they take neither required nor defaultValue, 400 computed_type, and neither do types link, file and button, 400 link_type. A field of type button holds no value: it has a label and at most one rule with the trigger entry.button_pressed, and cannot be filtered, sorted, grouped, summarized or used in a formula. A field of type file holds files from any place of the workspace, it cannot be sorted, grouped or used in a formula. Of a table in link that the account may not see it learns the same as of one that does not exist: 400 unknown_target, and in lookup 400 unknown_target_field. A formula that is not right answers 400 invalid_formula with formulaErrors.`,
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
    description: `${RULE} Changes name, description, label of a button, format, formula, required, default, order or how many entries a link takes, never what a link leads to or what a lookup reads. The type changes only with /conversion below the field. The first field has type text, url, email, number, date or single_select, otherwise 400 invalid_first_field. Returns it with its version.`,
    params: baseFieldParamsSchema,
    body: baseFieldChangeSchema,
    responses: { 200: baseFieldSchema },
    versioned: true,
    batch: async () => (await field()).PATCH,
  },
  {
    method: "GET",
    path: `${FIELD}/conversion`,
    summary: "Preview the conversion of a field to another type",
    description: `Changes nothing. ${RULE} Tells what becomes of every value, also of entries in the trash, and which formulas, lookups and saved views would no longer fit. Possible: ${CONVERSION_PAIRS}. Everything else answers 409 not_convertible, the same type 409 same_type. The first field takes only the types that can name an entry, otherwise 400 invalid_first_field. Values follow the rules of custom fields, see GET /api/v1/workspaces/{workspaceId}/fields/{fieldId}/conversion. A field gets at most ${MAX_FIELD_OPTIONS} options, otherwise 409 too_many_options.`,
    params: baseFieldParamsSchema,
    query: baseConversionQuerySchema,
    responses: { 200: baseConversionPreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${FIELD}/conversion`,
    summary: "Convert a field to another type",
    description: `${RULE} The field has the new type at once and is returned with it. Its values follow in the background, conversion of the field tells how far that is. Nobody has to wait: a value written meanwhile has the new type and stays, one of the former type is refused as for any other field. 409 conversion_outdated when the field, its options or what reads it changed since the preview, 409 conversion_unconfirmed when more values would be lost than emptied says, 409 conversion_running while the field is still converted. Each converted entry has a new version. Formulas and lookups that no longer fit become unavailable, saved views leave out what no longer fits.`,
    params: baseFieldParamsSchema,
    body: baseConversionSchema,
    responses: { 200: baseFieldSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: `${FIELD}/formulas`,
    summary: "The formulas that use a field",
    description:
      "For everybody who may see the base, paged with limit and cursor. Formulas of every base of the workspace that name the field, also behind a link. Without fields only id, name and tableId are returned.",
    params: baseFieldParamsSchema,
    query: baseFormulaUseListQuerySchema,
    responses: {
      200: listSchema(baseFormulaUseSchema).extend({
        hidden: z.int().meta({
          description:
            "How many more there are in all that the account may not see.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: "/api/v1/bases/{baseId}/tables/{tableId}/formula-check",
    summary: "Check a formula",
    description:
      "Tells whether a formula could be saved in this table and what its values would be, with entryId also the one of that entry. Changes nothing. Needs the permission to manage the base. Errors in the formula are no refusal, the answer is 200 with them.",
    params: baseFieldTableParamsSchema,
    body: baseFormulaCheckSchema,
    storesNothing: true,
    responses: { 200: baseFormulaCheckedSchema },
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
    description: `${RULE} Renames, recolors, sets the icon, moves or (de)activates it. 409 no_options for one of an earlier type of the field. Returns it with its version.`,
    params: baseFieldOptionParamsSchema,
    body: baseFieldOptionChangeSchema,
    responses: { 200: baseFieldOptionSchema },
    versioned: true,
    batch: async () => (await option()).PATCH,
  },
];
