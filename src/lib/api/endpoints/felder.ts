import { z } from "zod";
import { COLORS } from "@/lib/catalogs/rules";
import {
  canConvert,
  PREVIEW_OPTION_NAMES,
} from "@/lib/fields/conversion-rules";
import { FIELD_TYPES } from "@/lib/fields/value";
import { versionField, type Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import { listQuery } from "../query";
import { actorSchema } from "./aufgaben";
import { projectParamsSchema, workspaceParamsSchema } from "./zugriff";

export const CONVERSION_NOTICE_CODES = [
  "projects_without_history",
  "trashed_options_become_visible",
] as const;
export type ConversionNotice = (typeof CONVERSION_NOTICE_CODES)[number];

const nameField = z
  .string()
  .meta({ description: "1 to 100 characters after trimming." });
const descriptionField = z.string().meta({
  description:
    "Explains the field, shown at the title of its table column. Up to 2000 characters after trimming, empty without one.",
});
const typeField = z.enum(FIELD_TYPES);
export const MAX_NEW_OPTIONS = 100;
const colorField = z
  .enum(COLORS)
  .meta({ description: "A named color, its look depends on the theme." });
export const optionIconField = z.string().nullable().meta({
  description:
    "Name of an icon in the library of Qatlas One, a selection of Lucide, null for none.",
});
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
  "description",
  "type",
  "projectId",
  "archived",
  "version",
] as const;
export const FIELD_CORE_FIELDS = [
  "id",
  "name",
  "description",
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
  description: descriptionField,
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
  description: descriptionField.default(""),
  type: typeField,
  projectId: z.uuid().nullable().default(null).meta({
    description:
      "Creates the field for this project only. Without it the field belongs to the workspace.",
  }),
  options: z
    .array(
      z.strictObject({
        name: nameField,
        color: colorField.default("gray"),
        icon: optionIconField.optional(),
      }),
    )
    .max(MAX_NEW_OPTIONS)
    .optional()
    .meta({
      description: `Only for single_select and multi_select: its options in this order, at most ${MAX_NEW_OPTIONS}, no two of one name. Each counts as one change in the limit.`,
    }),
  addToProject: z.uuid().optional().meta({
    description:
      "Adds the new field to the tasks of this project as the last one, not required and without a default. Needs the permission to manage the project and counts as one change.",
  }),
  uniqueName: z.boolean().default(false).meta({
    description:
      "true: 409 instead of a second field of this name, archived ones included. Compared are the fields of the workspace and those of projectId, without projectId all that the account sees.",
  }),
});
export const fieldParamsSchema = workspaceParamsSchema.extend({
  fieldId: z.uuid(),
});
export const fieldChangeSchema = z
  .strictObject({
    version: versionField,
    name: nameField.optional(),
    description: descriptionField.optional().meta({
      description: "An empty text removes it. Up to 2000 characters.",
    }),
    archived: z.boolean().optional(),
    type: typeField.optional().meta({
      description:
        "Does not change here: any other than the current one answers 409. Use /conversion below the field.",
    }),
  })
  .refine(isChange, NO_CHANGE);

export const OPTION_FIELDS = [
  "id",
  "name",
  "color",
  "icon",
  "active",
  "version",
] as const;
export const OPTION_CORE_FIELDS = [
  "id",
  "name",
  "color",
  "icon",
  "active",
] as const;
export const optionSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  color: colorField,
  icon: optionIconField,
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
  icon: optionIconField.optional(),
});
export const optionParamsSchema = fieldParamsSchema.extend({
  optionId: z.uuid(),
});
export const optionChangeSchema = z
  .strictObject({
    version: versionField,
    name: nameField.optional(),
    color: colorField.optional(),
    icon: optionIconField.optional(),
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
  "description",
  "type",
  "archived",
  "target",
  "required",
  "alwaysShown",
  "defaultValue",
  "version",
] as const;
export const PROJECT_FIELD_CORE_FIELDS = [
  "id",
  "fieldId",
  "name",
  "description",
  "type",
  "target",
  "required",
] as const;
export const projectFieldSchema = z.object({
  id: z.uuid().meta({ description: "Id of the binding, not of the field." }),
  fieldId: z.uuid(),
  name: z.string().meta({ description: "Name of the field." }),
  description: z
    .string()
    .meta({ description: "Description of the field, empty without one." }),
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
  alwaysShown: z.boolean().meta({
    description:
      "For target task: the field is shown at a task also while it is empty. An empty field is otherwise only shown while it is required.",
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
  alwaysShown: z.boolean().default(false),
  defaultValue: valueField
    .default(null)
    .meta({ description: defaultDescription }),
  after: afterField.meta({
    description:
      "Puts it directly behind the binding with this id, null at the front. Without it at the end.",
  }),
});
export const projectFieldParamsSchema = projectParamsSchema.extend({
  projectFieldId: z.uuid(),
});
export const projectFieldChangeSchema = z
  .strictObject({
    version: versionField,
    required: z.boolean().optional(),
    alwaysShown: z.boolean().optional(),
    defaultValue: valueField
      .optional()
      .meta({ description: defaultDescription }),
    after: afterField,
  })
  .refine(isChange, NO_CHANGE);

export const removalSchema = z.strictObject({ version: versionField });

export const createdFieldSchema = fieldSchema.extend({
  options: z
    .array(optionSchema)
    .optional()
    .meta({ description: "Only when options were sent." }),
  projectField: projectFieldSchema
    .optional()
    .meta({ description: "Only when addToProject was sent." }),
});

export const LOST_VALUE_FIELDS = [
  "target",
  "id",
  "name",
  "shortId",
  "value",
  "text",
] as const;
const lostValueSchema = z.object({
  target: z
    .enum(["task", "project", "page"])
    .meta({ description: "What has the value." }),
  id: z.uuid().meta({ description: "Id of what has the value." }),
  name: z.string().meta({ description: "Title of the task or page, or name." }),
  shortId: z.string().nullable().meta({
    description: "Of a task its short id, such as WEB-12. null for all others.",
  }),
  value: valueField.meta({ description: "The value that would be emptied." }),
  text: z.string().meta({ description: "The value as people read it." }),
});
export const conversionQuerySchema = listQuery(
  LOST_VALUE_FIELDS,
  LOST_VALUE_FIELDS,
).extend({
  type: typeField.meta({ description: "The type to convert the field to." }),
});
const countField = (description: string) =>
  z.int().min(0).meta({ description });
const previewOptions = (description: string) =>
  z
    .object({
      total: countField("All of them."),
      unnamed: countField("Part of total that names leaves out."),
      names: z.array(z.string()).meta({
        description: `The first ${PREVIEW_OPTION_NAMES} of the others.`,
      }),
    })
    .meta({ description });
export const conversionPreviewSchema = listSchema(lostValueSchema).extend({
  type: typeField.meta({ description: "The new type." }),
  state: z.string().meta({
    description:
      "Opaque. The conversion demands it. Changes with every value, option, use and default value of the field and with the field itself.",
  }),
  values: z.object({
    total: countField("All values of the field, at tasks, projects and pages."),
    converted: countField("Those that are taken over."),
    notConvertible: countField(
      "Those that would be emptied, hidden ones included. The conversion demands this number.",
    ),
    hidden: countField(
      "Part of total: at tasks and pages in the trash and at everything else the account does not see.",
    ),
    hiddenNotConvertible: countField(
      "Part of notConvertible that data does not list, for the same reason.",
    ),
  }),
  newOptions: previewOptions(
    "Options that would be created. unnamed ones come only from values at tasks and pages in the trash.",
  ),
  reactivatedOptions: previewOptions(
    "Inactive options of an earlier type that would be chosen again. unnamed ones come only from values that are hidden here.",
  ),
  deactivatedOptions: countField(
    "Options that cannot be chosen anymore. They stay readable in the history.",
  ),
  defaults: z
    .object({
      total: countField("All default values of the field."),
      notConvertible: countField("Those that would be removed."),
      hidden: countField("Part of total in projects the account does not see."),
      hiddenNotConvertible: countField("Part of both."),
      items: z.array(
        z.object({
          projectFieldId: z.uuid(),
          projectId: z.uuid(),
          projectName: z.string(),
          target: z.enum(["task", "project"]),
          text: z.string(),
          newText: z.string().nullable().meta({
            description: "null: not convertible, the default is removed.",
          }),
        }),
      ),
    })
    .meta({ description: "items lists all that are not hidden." }),
  notices: z
    .array(
      z.object({
        code: z.enum(CONVERSION_NOTICE_CODES),
        message: z.string(),
      }),
    )
    .meta({ description: "Consequences to tell before converting." }),
});
export const conversionSchema = z.strictObject({
  type: typeField,
  state: z
    .string()
    .min(1)
    .max(200)
    .meta({ description: "state of the preview with this type." }),
  emptied: z.int().min(0).optional().meta({
    description:
      "Confirms the loss: values.notConvertible of the preview, hidden ones included. Can be left out when that is 0.",
  }),
});
export const convertedSchema = z.object({
  field: fieldSchema,
  converted: countField("Values that were taken over."),
  emptied: countField("Values that were emptied."),
});

export const promotionPreviewSchema = z.object({
  field: fieldSchema,
  existingField: fieldSchema.nullable().meta({
    description:
      "The unarchived field of the workspace that has the name already, whatever the case: the promotion answers 409 then. null when nothing is in the way.",
  }),
});
export const promotionSchema = z.strictObject({ version: versionField });
export const detachmentSchema = z.strictObject({
  version: versionField,
  projectId: z
    .uuid()
    .meta({ description: "The project that gets a field of its own." }),
});
export const detachedSchema = z.object({
  field: fieldSchema.meta({ description: "The new field of the project." }),
  projectField: projectFieldSchema.meta({
    description: "The binding, with its former id and the new fieldId.",
  }),
});

export const removedSchema = z.object({
  archived: z.boolean().meta({
    description:
      "true for a field of this project alone: it was archived and kept its binding. PATCH the field with archived false to undo.",
  }),
  field: fieldSchema.meta({ description: "The field as it is now." }),
  restore: z
    .object({
      fieldId: z.uuid(),
      required: z.boolean(),
      alwaysShown: z.boolean(),
      defaultValue: valueField.meta({
        description: "null also when the former one is not valid any more.",
      }),
      after: z.uuid().nullable().meta({
        description: "The binding it stood behind, null at the front.",
      }),
    })
    .nullable()
    .meta({
      description:
        "For a field of the workspace: send it to POST on the fields of the project to undo. null when archived.",
    }),
});

const fieldTrashKind = z.enum(["field", "option"]);
const restorableUntil = z.string().nullable();
const trashedFieldShape = {
  kind: fieldTrashKind,
  id: z.uuid(),
  name: z.string(),
  type: typeField.meta({
    description: "Of the field, or of the one the option belongs to.",
  }),
  project: z.object({ id: z.uuid(), name: z.string() }).nullable().meta({
    description:
      "The only project that the field belongs to, null for one of the workspace.",
  }),
  field: z.object({ id: z.uuid(), name: z.string() }).nullable().meta({
    description: "What an option belongs to, null for a field.",
  }),
  deletedAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC. null unless the account may see the history in the project.",
  }),
  deletedOn: z
    .string()
    .meta({ description: "Date of the deletion in UTC, YYYY-MM-DD." }),
  deletedBy: actorSchema
    .nullable()
    .meta({ description: "null like deletedAt." }),
  restorableUntil: restorableUntil.meta({
    description:
      "ISO 8601 in UTC. After that it is deleted for good. Where deletedAt is null, only the day, at 00:00 UTC. null when the workspace keeps its trash without an end.",
  }),
  version: z.int().meta({ description: "Needed to restore it." }),
};
export const trashedFieldSchema = z.object(trashedFieldShape);
export const FIELD_TRASH_FIELDS = Object.keys(trashedFieldShape);
export const fieldTrashListQuerySchema = listQuery(
  FIELD_TRASH_FIELDS,
  FIELD_TRASH_FIELDS,
).extend({
  projectId: z.uuid().optional().meta({
    description: "Only what belongs to this project alone. All without it.",
  }),
});
export const fieldTrashCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  kind: fieldTrashKind,
  id: z.uuid(),
});
export const fieldRestorationSchema = z.strictObject({ version: versionField });

const valueCounts = z
  .object({
    total: countField("All of them."),
    tasks: countField("Those at tasks."),
    projects: countField("Those at projects."),
    pages: countField("Those at pages."),
    hidden: countField(
      "Part of total: at tasks and pages in the trash and at everything else the account does not see.",
    ),
  })
  .meta({
    description:
      "Values there are. Those in personal areas that the account does not see are not counted.",
  });
const previewEnd = restorableUntil.meta({
  description:
    "Until when it could be restored, ISO 8601 in UTC. null when the workspace keeps its trash without an end.",
});
export const fieldDeletionPreviewSchema = z.object({
  inUse: z.boolean().meta({
    description:
      "false when nothing has a value and, of a field of the workspace, no project uses it.",
  }),
  values: valueCounts,
  projects: z
    .object({
      total: countField("All of them."),
      hidden: countField("Part of total that the account does not see."),
      items: z
        .array(z.object({ id: z.uuid(), name: z.string() }))
        .meta({ description: "The others, by name." }),
    })
    .meta({
      description:
        "The projects that keep a field of the workspace as one of their own. None for a field of a project.",
    }),
  restorableUntil: previewEnd,
});
export const optionDeletionPreviewSchema = z.object({
  inUse: z.boolean().meta({
    description:
      "true: without a replacement the option stays and is only deactivated.",
  }),
  values: valueCounts,
  defaults: z
    .object({
      total: countField("All of them."),
      hidden: countField("Part of total that the account does not see."),
    })
    .meta({
      description: "Uses in projects with the option as default value.",
    }),
  restorableUntil: previewEnd,
});
export const optionDeletionQuerySchema = z.strictObject({
  replaceWith: z.uuid().optional().meta({
    description:
      "Another active option of the field. Every value and default value that has the deleted one gets it instead, also in the trash and where the account does not see them.",
  }),
});
export const deletedOptionSchema = z.object({
  deleted: z.boolean().meta({
    description:
      "false: something still has the option, so it was deactivated and stays readable there. PATCH it with active true to undo.",
  }),
  version: z.int().meta({
    description:
      "Needed to restore the option, or to change a deactivated one.",
  }),
  restorableUntil: restorableUntil.meta({
    description: "As in the trash. Also null for a deactivated one.",
  }),
});

const pairs = (possible: boolean) =>
  FIELD_TYPES.map((from) => ({
    from,
    to: FIELD_TYPES.filter(
      (to) => to !== from && canConvert(from, to) === possible,
    ),
  }))
    .filter(({ to }) => to.length > 0)
    .map(({ from, to }) => `${from} to ${to.join(", ")}`)
    .join("; ");
/** How a value becomes one of another type (src/lib/fields/conversion-rules.ts). */
const CONVERSION_RULES = [
  `Possible: ${pairs(true)}. Refused with 409: ${pairs(false)}.`,
  "A value counts by its text: a number as 1.5, a date as YYYY-MM-DD, true as Ja and false as Nein, an option by name, several options as their names with comma and space in between.",
  "To number: digits with an optional minus and one point or comma for the fraction, at most 15 digits. Not with a leading zero (a code) and not like 1.234 or 1,234, which can also mean a thousand; 0.125 is clear.",
  "To date: YYYY-MM-DD or D.M.YYYY.",
  "To checkbox: ja, yes, true or nein, no, false in any case.",
  "To single_select and multi_select: one option with the text as its name, spaces collapsed, at most 100 characters. A list is not split. An option of the field with this name is used and reactivated if need be, otherwise one is created, equal texts share it.",
  "A field of accounts converts to nothing and nothing to it, because names of accounts are not unique. Create a new field instead.",
  "409 conversion_hidden_options, in the preview already, when an option would have to be created after a value the account cannot reach: an owner of the workspace can convert the field.",
  "Between single_select and multi_select the options stay. From multi_select to anything but text only values with exactly one option are taken over.",
  "Empty stays empty and differs from 0 and false.",
].join(" ");

const FIELDS = "/api/v1/workspaces/{workspaceId}/fields";
const OPTIONS = `${FIELDS}/{fieldId}/options`;
const PROJECT_FIELDS = "/api/v1/projects/{projectId}/fields";
const MANAGE =
  "A field of the workspace needs the permission to manage its catalogs and an account with two-factor authentication, a field of one project the permission to manage that project.";
const UNSEEN =
  "Values and projects that the account does not see are counted, except for those in personal areas, which nothing here tells of.";
const PROMOTE =
  "Needs the permission to manage the project of the field as well as the one to manage the catalogs of the workspace, and an account with two-factor authentication.";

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
    description: `${MANAGE} It appears at no task or project until it is added to a project, which addToProject does in the same call. Pages can have it at once. options and addToProject are done together with the field, all or nothing.`,
    params: workspaceParamsSchema,
    body: fieldCreationSchema,
    responses: { 201: createdFieldSchema },
    errors: [409],
  },
  {
    method: "PATCH",
    path: `${FIELDS}/{fieldId}`,
    summary: "Rename, describe or archive a custom field",
    description: `${MANAGE} The type only changes with /conversion below the field. Returns the changed field with its new version.`,
    params: fieldParamsSchema,
    body: fieldChangeSchema,
    responses: { 200: fieldSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: `${FIELDS}/{fieldId}`,
    right: "delete",
    summary: "Move a custom field to the trash",
    description: `${MANAGE} Its values and its use in a project go along. A field of the workspace stays in every project that uses it, for its tasks, for itself or for one of its pages: each gets a field of its own instead, with the same name, description, type and options, all with new ids, which takes over the use there with its settings and default value, the values of the tasks, of the project and of its pages, and the place in its saved views and automations. So only values at pages outside of these projects, and at tasks that are in none of them, go to the trash. This holds for projects that the account does not see as well, which the answer does not tell of. Versions of each task, project and page with a value go up, the history of a task has no entry and goes on naming the field. Needs the version in If-Match. Until restorableUntil it can be restored, meanwhile only the trash shows it. PATCH with archived true keeps the field and its values where they are instead.`,
    params: fieldParamsSchema,
    responses: { 200: trashedFieldSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${FIELDS}/{fieldId}/deletion-preview`,
    summary: "What deleting a custom field would change",
    description: `Changes nothing, and is refused like the deletion. ${MANAGE} ${UNSEEN}`,
    params: fieldParamsSchema,
    responses: { 200: fieldDeletionPreviewSchema },
  },
  {
    method: "POST",
    path: `${FIELDS}/{fieldId}/restore`,
    summary: "Restore a custom field from the trash",
    description: `${MANAGE} It comes back with its options and with the values and uses that went to the trash with it. A project that got a field of its own instead keeps that one with its values, add the restored field there to use it again. Another field may have the same name by now. 404 for one that is not in the trash, not any more, or that the account may not restore.`,
    params: fieldParamsSchema,
    body: fieldRestorationSchema,
    responses: { 200: fieldSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/trash/fields",
    summary: "The deleted custom fields and options of a workspace",
    description:
      "Those the account may restore, the last deleted one first, paged with limit and cursor. An option of a field that is in the trash itself is listed again once that is restored. The workspace sets how long one stays, 30 days unless changed.",
    params: workspaceParamsSchema,
    query: fieldTrashListQuerySchema,
    responses: { 200: listSchema(trashedFieldSchema) },
  },
  {
    method: "GET",
    path: `${FIELDS}/{fieldId}/conversion`,
    summary: "Preview the conversion of a custom field to another type",
    description: `Changes nothing. ${MANAGE} data lists the values that cannot be converted at tasks, projects and pages the account sees, sorted by name, paged with limit and cursor. The other members are the same on every page. Values at projects have no history: only this preview names them. ${CONVERSION_RULES}`,
    params: fieldParamsSchema,
    query: conversionQuerySchema,
    responses: { 200: conversionPreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${FIELDS}/{fieldId}/conversion`,
    summary: "Convert a custom field to another type",
    description: `${MANAGE} Converts the field with all of its values and default values, all or nothing, also in the trash and where the account does not see them. The rules are those of the preview. The field keeps its id, its use in projects stays required and in order. The history of each task and the versions of each page keep the former value. Versions of the field and of each task, project and page with a value go up. 409 conversion_outdated when anything changed since the preview, 409 conversion_unconfirmed when values would be emptied and 'emptied' does not name their number. Not for an archived field and not part of a batch.`,
    params: fieldParamsSchema,
    body: conversionSchema,
    responses: { 200: convertedSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: `${FIELDS}/{fieldId}/promotion`,
    summary:
      "Check whether a field of a project can become one of the workspace",
    description: `Changes nothing. ${PROMOTE} Names the field of the workspace that has the name already. Fields of other projects are not told of and not in the way.`,
    params: fieldParamsSchema,
    responses: { 200: promotionPreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${FIELDS}/{fieldId}/promotion`,
    summary: "Make a field of a project one of the workspace",
    description: `${PROMOTE} Every project can use the field then, and every member of the workspace sees its name and options. Its id, options, values, uses and default values stay, also at pages that have left the project. 409 when the workspace has an unarchived field of this name, when the field is archived or when it belongs to the workspace already. Returns the field with its new version.`,
    params: fieldParamsSchema,
    body: promotionSchema,
    responses: { 200: fieldSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${FIELDS}/{fieldId}/detachment`,
    summary:
      "Give a project a field of its own in place of one of the workspace",
    description:
      "Needs the permission to manage the project. Only for a field of the workspace that the tasks of the project use, others answer 409. Creates a field of the project with the same name, description, type and options, all with new ids. It takes over the use in the project with its settings, order and default value, and the values of the tasks, also in the trash and where the account does not see them. A task that is in other projects too keeps the value of the former field besides. The saved views and the automations of the project name the new field from then on. The field of the workspace does not change, nor do its values at projects and pages, nor anything outside of the project, such as the views across projects. Versions of the tasks go up, their history has no entry. 403 when automations of the project name the field and the token has no right to change webhooks and automations, nothing is changed then. version is that of the field of the workspace.",
    params: fieldParamsSchema,
    body: detachmentSchema,
    responses: { 200: detachedSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: OPTIONS,
    summary: "The options of a custom field",
    description:
      "In their order, inactive ones included, paged with limit and cursor. A field whose type has no options has none, or inactive ones of an earlier type that keep the history readable. Without fields version is left out.",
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
    batch: async () =>
      (
        await import("@/app/api/v1/workspaces/[workspaceId]/fields/[fieldId]/options/route")
      ).POST,
  },
  {
    method: "PATCH",
    path: `${OPTIONS}/{optionId}`,
    summary: "Change an option of a custom field",
    description: `Renames, recolors, sets the icon, moves, deactivates or reactivates. ${MANAGE} 409 while the type of the field has no options. Returns the changed option with its new version.`,
    params: optionParamsSchema,
    body: optionChangeSchema,
    responses: { 200: optionSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: `${OPTIONS}/{optionId}`,
    right: "delete",
    summary: "Delete an option of a custom field",
    description: `${MANAGE} Without replaceWith an option that a value or a default value still has is only deactivated: it stays readable there and cannot be chosen anymore. One that nothing has goes to the trash. With replaceWith everything gets the other option first, which the history of each task and the versions of each page tell, and it is not taken back with the option. Saved views, automations and templates that name the option are not changed. Needs the version in If-Match. 409 while the type of the field has no options.`,
    params: optionParamsSchema,
    query: optionDeletionQuerySchema,
    responses: { 200: deletedOptionSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${OPTIONS}/{optionId}/deletion-preview`,
    summary: "What deleting an option of a custom field would change",
    description: `Changes nothing, and is refused like the deletion. ${MANAGE} ${UNSEEN}`,
    params: optionParamsSchema,
    responses: { 200: optionDeletionPreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${OPTIONS}/{optionId}/restore`,
    summary: "Restore an option of a custom field from the trash",
    description: `${MANAGE} It stands where it stood and can be chosen again. Values that were replaced stay as they are. 404 for one that is not in the trash, not any more, or whose field is in the trash itself.`,
    params: optionParamsSchema,
    body: fieldRestorationSchema,
    responses: { 200: optionSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: PROJECT_FIELDS,
    summary: "The custom fields used in a project",
    description:
      "For every member of the project, in their order, paged with limit and cursor. Without fields archived, defaultValue and version are left out. name, description, type and archived are those of the field itself: when they change, the changes of the workspace name the field_definition, not the project_field.",
    params: projectParamsSchema,
    query: projectFieldListQuerySchema,
    responses: { 200: listSchema(projectFieldSchema) },
  },
  {
    method: "POST",
    path: PROJECT_FIELDS,
    summary: "Add a custom field to a project",
    description:
      "Needs the permission to manage the project. Without after the field is the last in the order. 409 when it is archived or already there for this target.",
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
      "Required, shown while empty, default value and order. Needs the permission to manage the project. Returns the changed binding with its new version.",
    params: projectFieldParamsSchema,
    body: projectFieldChangeSchema,
    responses: { 200: projectFieldSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${PROJECT_FIELDS}/{projectFieldId}/removal`,
    summary: "Take a custom field from the tasks of a project",
    description:
      "Needs the permission to manage the project. All values stay. A field of the workspace loses its use in the project and answers what restores it. A value of it that only projects in personal areas use from then on is hidden from everybody else until a project of the team uses the field again. A field of this project alone is archived instead. Automations of the project that name the field stay. version is that of the binding. 409 for a binding of the project itself and for an archived field.",
    params: projectFieldParamsSchema,
    body: removalSchema,
    responses: { 200: removedSchema },
    versioned: true,
  },
];
