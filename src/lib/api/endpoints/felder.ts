import { z } from "zod";
import { COLORS } from "@/lib/catalogs/rules";
import { FIELD_TYPES } from "@/lib/fields/value";
import { versionField, type Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import { listQuery } from "../query";
import { projectParamsSchema, workspaceParamsSchema } from "./zugriff";

const nameField = z
  .string()
  .meta({ description: "1 to 100 characters after trimming." });
const typeField = z.enum(FIELD_TYPES);
const colorField = z
  .enum(COLORS)
  .meta({ description: "A named color, its look depends on the theme." });
const versionOutput = z
  .int()
  .meta({ description: "Needed to change the object." });
const afterField = z.uuid().nullable().optional().meta({
  description:
    "Moves it directly behind the one with this id, null moves it to the front.",
});
const isChange = (change: object) =>
  Object.entries(change).some(
    ([key, value]) => key !== "version" && value !== undefined,
  );
const NO_CHANGE = "Send at least one change besides 'version'.";

function listSchema(entry: z.ZodObject) {
  return z.object({
    data: z.array(entry.partial()),
    nextCursor: z.string().nullable().meta({
      description: "Cursor of the next page, null on the last page.",
    }),
  });
}

export const FIELD_FIELDS = [
  "id",
  "name",
  "type",
  "projectId",
  "archived",
  "version",
] as const;
export const FIELD_CORE_FIELDS = [
  "id",
  "name",
  "type",
  "projectId",
  "archived",
] as const;
export const fieldSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid().nullable().meta({
    description:
      "The only project that can use the field, null for a field of the workspace.",
  }),
  name: z.string(),
  type: typeField,
  archived: z.boolean().meta({
    description:
      "An archived field keeps its values, but cannot be added to a project.",
  }),
  version: versionOutput,
});
export const fieldListQuerySchema = listQuery(FIELD_FIELDS, FIELD_CORE_FIELDS);
export const fieldCursorSchema = z.object({ name: z.string(), id: z.uuid() });
export const fieldCreationSchema = z.strictObject({
  name: nameField,
  type: typeField,
  projectId: z.uuid().nullable().default(null).meta({
    description:
      "Creates the field for this project only. Without it the field belongs to the workspace.",
  }),
});
export const fieldParamsSchema = workspaceParamsSchema.extend({
  fieldId: z.uuid(),
});
export const fieldChangeSchema = z
  .strictObject({
    version: versionField,
    name: nameField.optional(),
    archived: z.boolean().optional(),
    type: typeField.optional().meta({
      description:
        "The type cannot change: any other than the current one answers 409.",
    }),
  })
  .refine(isChange, NO_CHANGE);

export const OPTION_FIELDS = [
  "id",
  "name",
  "color",
  "active",
  "version",
] as const;
export const OPTION_CORE_FIELDS = ["id", "name", "color", "active"] as const;
export const optionSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  color: colorField,
  active: z.boolean().meta({
    description:
      "An inactive option stays readable in existing values, but cannot be chosen anymore.",
  }),
  version: versionOutput,
});
export const optionListQuerySchema = listQuery(
  OPTION_FIELDS,
  OPTION_CORE_FIELDS,
);
export const optionCreationSchema = z.strictObject({
  name: nameField,
  color: colorField.default("gray"),
});
export const optionParamsSchema = fieldParamsSchema.extend({
  optionId: z.uuid(),
});
export const optionChangeSchema = z
  .strictObject({
    version: versionField,
    name: nameField.optional(),
    color: colorField.optional(),
    active: z.boolean().optional(),
    after: afterField,
  })
  .refine(isChange, NO_CHANGE);

const defaultDescription =
  "Text, date as YYYY-MM-DD, option id or account id as string, number, boolean, or a list of option ids, as the type of the field demands. null is no default, which differs from 0 and false.";
export const PROJECT_FIELD_FIELDS = [
  "id",
  "fieldId",
  "name",
  "type",
  "archived",
  "target",
  "required",
  "defaultValue",
  "version",
] as const;
export const PROJECT_FIELD_CORE_FIELDS = [
  "id",
  "fieldId",
  "name",
  "type",
  "target",
  "required",
] as const;
export const projectFieldSchema = z.object({
  id: z.uuid().meta({ description: "Id of the binding, not of the field." }),
  fieldId: z.uuid(),
  name: z.string().meta({ description: "Name of the field." }),
  type: typeField,
  archived: z.boolean().meta({ description: "Whether the field is archived." }),
  target: z.enum(["task", "project"]).meta({
    description:
      "Whether the tasks of the project carry the field or the project itself.",
  }),
  required: z.boolean().meta({
    description:
      "For target task: a task of the project cannot be done while the field is empty. Tasks that are done already stay done.",
  }),
  defaultValue: valueField.meta({
    description: `${defaultDescription} Skipped when it is no longer valid, for example because its option is inactive.`,
  }),
  version: versionOutput,
});
export const projectFieldListQuerySchema = listQuery(
  PROJECT_FIELD_FIELDS,
  PROJECT_FIELD_CORE_FIELDS,
);
export const projectFieldCreationSchema = z.strictObject({
  fieldId: z.uuid().meta({
    description: "An unarchived field of the workspace or of this project.",
  }),
  target: z.enum(["task", "project"]).default("task"),
  required: z.boolean().default(false),
  defaultValue: valueField
    .default(null)
    .meta({ description: defaultDescription }),
});
export const projectFieldParamsSchema = projectParamsSchema.extend({
  projectFieldId: z.uuid(),
});
export const projectFieldChangeSchema = z
  .strictObject({
    version: versionField,
    required: z.boolean().optional(),
    defaultValue: valueField
      .optional()
      .meta({ description: defaultDescription }),
    after: afterField,
  })
  .refine(isChange, NO_CHANGE);

const FIELDS = "/api/v1/workspaces/{workspaceId}/fields";
const OPTIONS = `${FIELDS}/{fieldId}/options`;
const PROJECT_FIELDS = "/api/v1/projects/{projectId}/fields";
const MANAGE =
  "A field of the workspace needs the permission to manage its catalogs and an account with two-factor authentication, a field of one project the permission to manage that project.";

export const felderEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: FIELDS,
    summary: "The custom fields of a workspace",
    description:
      "The fields of the workspace and those of the projects the account sees, archived ones included. Sorted by name, paged with limit and cursor. Without fields version is left out.",
    params: workspaceParamsSchema,
    query: fieldListQuerySchema,
    responses: { 200: listSchema(fieldSchema) },
  },
  {
    method: "POST",
    path: FIELDS,
    summary: "Create a custom field",
    description: `${MANAGE} It appears nowhere until it is added to a project.`,
    params: workspaceParamsSchema,
    body: fieldCreationSchema,
    responses: { 201: fieldSchema },
  },
  {
    method: "PATCH",
    path: `${FIELDS}/{fieldId}`,
    summary: "Rename or archive a custom field",
    description: `${MANAGE} Fields cannot be deleted and keep their type. Returns the changed field with its new version.`,
    params: fieldParamsSchema,
    body: fieldChangeSchema,
    responses: { 200: fieldSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: OPTIONS,
    summary: "The options of a custom field",
    description:
      "In their order, inactive ones included, paged with limit and cursor. Empty for a field whose type has no options. Without fields version is left out.",
    params: fieldParamsSchema,
    query: optionListQuerySchema,
    responses: { 200: listSchema(optionSchema) },
  },
  {
    method: "POST",
    path: OPTIONS,
    summary: "Add an option to a custom field",
    description: `${MANAGE} Only for single_select and multi_select, others answer 409. The new option is active and the last in the order.`,
    params: fieldParamsSchema,
    body: optionCreationSchema,
    responses: { 201: optionSchema },
    errors: [409],
  },
  {
    method: "PATCH",
    path: `${OPTIONS}/{optionId}`,
    summary: "Change an option of a custom field",
    description: `Renames, recolors, moves, deactivates or reactivates. ${MANAGE} Options cannot be deleted. Returns the changed option with its new version.`,
    params: optionParamsSchema,
    body: optionChangeSchema,
    responses: { 200: optionSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: PROJECT_FIELDS,
    summary: "The custom fields used in a project",
    description:
      "For every member of the project, in their order, paged with limit and cursor. Without fields archived, defaultValue and version are left out. name, type and archived are those of the field itself: when they change, the changes of the workspace name the field_definition, not the project_field.",
    params: projectParamsSchema,
    query: projectFieldListQuerySchema,
    responses: { 200: listSchema(projectFieldSchema) },
  },
  {
    method: "POST",
    path: PROJECT_FIELDS,
    summary: "Add a custom field to a project",
    description:
      "Needs the permission to manage the project. The field is the last in the order. 409 when it is archived or already there for this target.",
    params: projectParamsSchema,
    body: projectFieldCreationSchema,
    responses: { 201: projectFieldSchema },
    errors: [409],
  },
  {
    method: "PATCH",
    path: `${PROJECT_FIELDS}/{projectFieldId}`,
    summary: "Change how a project uses a custom field",
    description:
      "Required, default value and order. Needs the permission to manage the project. Returns the changed binding with its new version.",
    params: projectFieldParamsSchema,
    body: projectFieldChangeSchema,
    responses: { 200: projectFieldSchema },
    versioned: true,
  },
];
