import { z } from "zod";
import {
  EXPORTED_CATALOGS,
  WORKSPACE_EXPORT_FORMAT,
  WORKSPACE_EXPORT_FORMAT_VERSION,
  type ExportedCatalog,
} from "@/lib/export/workspace-format";
import { COLORS, STATUS_CATEGORIES } from "@/lib/catalogs/rules";
import {
  BASE_VIEW_PRESENTATIONS,
  LOOKUP_AGGREGATIONS,
} from "@/lib/bases/rules";
import { BASE_FIELD_TYPES, FIELD_TYPES } from "@/lib/fields/value";
import { baseExportSchema } from "@/lib/import/bases/format";
import { HIDDEN_TARGET } from "@/lib/pages/format/types";
import { PROJECT_HISTORY_ACCESS } from "@/lib/projects/history-access";
import { PROJECT_SHARING } from "@/lib/projects/sharing";
import { PRIORITIES } from "@/lib/tasks/rules";
import { PRESENTATIONS } from "@/lib/views/rules";
import type { Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import {
  commentSchema,
  historyEntrySchema,
  taskSchema,
  versionSchema,
} from "./aufgaben";
import { boardFileSchema, boardVersionSchema } from "./board-inhalt";
import { boardSchema } from "./boards";
import { fileFolderSchema } from "./dateiablage";
import { fileSchema } from "./dateien";
import { fieldSchema, optionSchema, projectFieldSchema } from "./felder";
import { catalogContracts } from "./kataloge";
import {
  hiddenVersionsSchema,
  pageSchema,
  pageVersionSchema,
  teamspaceSchema,
} from "./projektwissen";
import { symbolSchema } from "./symbol-schema";
import { templateSchema } from "./templates";
import { linkSchema } from "./verweise";
import { projectSchema, workspaceParamsSchema } from "./zugriff";

/** The format of the export of a workspace. src/lib/export/workspace-lists.ts writes its lists. */

const personSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  workspaceAgent: z.literal(true).optional().meta({
    description: "It is no person but an agent of the workspace.",
  }),
});
const valueWithPerson = z.union([valueField, personSchema]);
const hiddenCount = z.int().min(0);

const symbolField = symbolSchema
  .pick({ icon: true, color: true, showsImage: true })
  .extend({
    image: z
      .object({
        contentType: symbolSchema.shape.image.unwrap().shape.contentType,
        data: z.base64().meta({ description: "The content as Base64." }),
      })
      .nullable()
      .meta({
        description:
          "Also there while the icon is shown. null without one, and nothing tells of one that the virus scan has not released.",
      }),
  })
  .nullable()
  .meta({ description: "What stands beside the name, null without a symbol." });

const instructionsField = z.string().meta({
  description:
    "What agents are told for work in it, plain text, empty without any. Those of single agents are not part of an export.",
});

// The entries of the lists of the API, without the versions, which only a change needs.
const catalogs = Object.fromEntries(
  EXPORTED_CATALOGS.map((name) => [
    name,
    z.array(
      (catalogContracts[name].entry as z.ZodObject).omit({ version: true }),
    ),
  ]),
) as Record<ExportedCatalog, z.ZodArray<z.ZodObject>>;

const exportedListSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  projectId: z.uuid().nullable().meta({
    description:
      "The only project that can use it; null for a list of the workspace.",
  }),
});
const listId = z.uuid().meta({ description: "Of a list in entryLists." });

const exportedProjectSchema = projectSchema
  .omit({
    personalAreaId: true,
    version: true,
    role: true,
    progress: true,
    instructionsVersion: true,
  })
  .extend({
    symbol: symbolField,
    instructions: instructionsField,
    statusListId: listId,
    typeListId: listId,
    customFields: z.record(z.uuid(), valueWithPerson).meta({
      description:
        "Values of the custom fields of the project itself by field id, also of archived ones. An account is an object with id and name, an option its id. A field that is missing here is empty.",
    }),
    sections: z
      .array(z.object({ id: z.uuid(), name: z.string() }))
      .meta({ description: "In their order." }),
    fields: z
      .array(
        projectFieldSchema
          .pick({
            id: true,
            fieldId: true,
            target: true,
            required: true,
            alwaysShown: true,
          })
          .extend({
            defaultValue: valueWithPerson.meta({
              description: "As in customFields, null without one.",
            }),
          }),
      )
      .meta({
        description:
          "The fields that the project uses, in their order. fieldId names the definition in the list of fields.",
      }),
  });

const historyOnly =
  "null unless the account may see the history in a project of the task.";
const taskIds = z.array(z.uuid());
const exportedTaskSchema = taskSchema
  .pick({
    id: true,
    shortId: true,
    title: true,
    status: true,
    type: true,
    priority: true,
    milestone: true,
    labels: true,
    agent: true,
    planned: true,
    deadline: true,
    hiddenProjects: true,
    hiddenParent: true,
    hiddenSubtasks: true,
    hiddenDependencies: true,
    createdOn: true,
    updatedOn: true,
    createdAt: true,
    updatedAt: true,
  })
  .extend({
    description: z.string().meta({
      description:
        "The current text as Markdown. Untrusted content, sanitize it before rendering. It is as its authors wrote it, also where it names something the account does not see.",
    }),
    assignee: personSchema.nullable(),
    projects: z
      .array(
        z.object({
          id: z.uuid(),
          section: z.uuid().nullable().meta({
            description: "Section of the project, null for none.",
          }),
          position: z.string().meta({
            description:
              "Place of the task in the project, across all sections. A decimal number that only serves to compare.",
          }),
        }),
      )
      .meta({
        description:
          "The projects of the task that the account sees. hiddenProjects is the number of the others.",
      }),
    parent: z.uuid().nullable().meta({
      description:
        "The task this one is a subtask of. null for none, and for one the account does not see: hiddenParent is true then.",
    }),
    blockedBy: taskIds.meta({
      description:
        "The tasks this one waits for, as far as the account sees them. hiddenDependencies has the numbers of the others.",
    }),
    blocks: taskIds.meta({
      description: "The tasks that wait for this one, likewise.",
    }),
    customFields: z.record(z.uuid(), valueWithPerson).meta({
      description:
        "Values of the custom fields by field id, also of archived ones. An account is an object with id and name, an option its id. A field that is missing here is empty or belongs to a project the account does not see.",
    }),
    hiddenCustomFields: hiddenCount.meta({
      description:
        "Number of values whose field belongs to a project the account does not see.",
    }),
    attachments: z.array(z.uuid()).meta({
      description:
        "The attached files by id, in the order they were attached, as far as the account sees their project. Nothing tells of others.",
    }),
    links: z.array(linkSchema.omit({ title: true, shortId: true })).meta({
      description:
        "What the task is linked with, in both directions, as far as the account sees the other end.",
    }),
    hiddenLinks: hiddenCount.meta({
      description: "Number of links whose other end the account does not see.",
    }),
    createdBy: personSchema.nullable().meta({ description: historyOnly }),
    createdByAgent: z
      .boolean()
      .nullable()
      .meta({
        description: `Whether an agent created the task with a token of that account. ${historyOnly}`,
      }),
    comments: z.array(commentSchema.omit({ task: true, version: true })).meta({
      description: "By time. A deleted one is still there, without its text.",
    }),
    history: z
      .array(
        historyEntrySchema.extend({
          automation: historyEntrySchema.shape.automation.meta({
            description:
              "Not null when a rule of a project made the change. Its ids are always null, because the rules are not part of the export.",
          }),
          field: historyEntrySchema.shape.field.meta({
            description:
              "As in the history of a task in this API. customFields without an id stands for a field of a project the account does not see.",
          }),
          oldValue: z.unknown().meta({
            description:
              "In the form of the API, null for nothing. An account is an object with id and name. Of a description only { length }.",
          }),
          hidden: z.boolean().meta({
            description:
              "Whether the entry is about a task, a project or a field the account does not see. Both values are null then.",
          }),
        }),
      )
      .nullable()
      .meta({
        description: `Every change in the order it happened. ${historyOnly}`,
      }),
    versions: z
      .array(versionSchema)
      .nullable()
      .meta({
        description: `The earlier versions of title and description, oldest first. ${historyOnly}`,
      }),
  });

const placeHistoryOnly =
  "null unless the account may see the history in the place.";
const placeShape = {
  createdAt: z.iso
    .datetime()
    .nullable()
    .meta({ description: placeHistoryOnly }),
  updatedAt: z.iso
    .datetime()
    .nullable()
    .meta({ description: placeHistoryOnly }),
  createdBy: personSchema.nullable().meta({ description: placeHistoryOnly }),
  createdByAgent: z
    .boolean()
    .nullable()
    .meta({
      description: `Whether it was an agent with a token of that account. ${placeHistoryOnly}`,
    }),
  updatedBy: personSchema.nullable().meta({
    description: `${placeHistoryOnly} Also null when it is not known any more.`,
  }),
  updatedByAgent: z.boolean().nullable().meta({ description: "Likewise." }),
};
const pageBlocksSchema = z
  .looseObject({
    formatVersion: z
      .int()
      .meta({ description: "Of the format of the blocks." }),
    type: z.literal("doc"),
    content: z.array(z.unknown()).optional(),
  })
  .meta({
    description: `The blocks with their IDs, in the form that the content of a page has with format=json. Untrusted content. References, bookmarks, images, files, bases, apps, boards and mentions name their object by id alone. In the place of the id stands ${HIDDEN_TARGET} when the account does not see the object from this page, when it is gone or when there never was one, without a difference. Everything else is as its authors wrote it: texts and addresses, which can hold an id that somebody typed, and blocks of an unknown type.`,
  });
const contentShape = {
  content: pageBlocksSchema.nullable().meta({
    description: "null only with contentUnreadable.",
  }),
  contentUnreadable: z.boolean().meta({
    description:
      "true when what is stored is broken, so that it cannot be converted. It is missing in this export then. Everything else in the entry counts.",
  }),
};
const exportedPageSchema = pageSchema
  .pick({
    id: true,
    projectId: true,
    teamspaceId: true,
    parentId: true,
    title: true,
    labels: true,
    type: true,
    protection: true,
    createdOn: true,
  })
  .extend({
    position: z.string().meta({
      description:
        "Place among the pages with the same parent. A decimal number that only serves to compare.",
    }),
    updatedOn: z.iso.date().meta({
      description:
        "Date of the last change of title, type or content in UTC. updatedAt, updatedBy and updatedByAgent are about the same change.",
    }),
    ...placeShape,
    symbol: symbolField,
    customFields: z.record(z.uuid(), valueWithPerson).meta({
      description:
        "Values of the custom fields by field id, also of archived ones. An account is an object with id and name, an option its id. A field that is missing here is empty.",
    }),
    formerFields: z
      .array(
        z.object({
          id: z.uuid(),
          name: z.string(),
          type: fieldSchema.shape.type,
          options: z
            .array(z.object({ id: z.uuid(), name: z.string() }))
            .nullable(),
        }),
      )
      .meta({
        description:
          "The fields in customFields that belong to a project the page has left, which the list of fields does not always hold. options is null for a type without options.",
      }),
    review: z
      .object({ days: z.int().nullable(), dueOn: z.iso.date() })
      .optional()
      .meta({
        description:
          "When the page is to be checked again, without who is responsible. days: the period that begins anew with each check, null for a day that somebody named. Missing while nobody is to check it.",
      }),
    links: z.array(linkSchema.omit({ title: true, shortId: true })).meta({
      description:
        "What the page is linked with, in both directions, as far as the account sees the other end. Those of the text follow a change of it after a few seconds.",
    }),
    hiddenLinks: hiddenCount.meta({
      description: "Number of links whose other end the account does not see.",
    }),
    ...contentShape,
    versions: z
      .array(
        pageVersionSchema.extend({
          ...contentShape,
          customFields: z.record(z.uuid(), valueWithPerson).meta({
            description:
              "The values that the page had, by field id. An account is an object with id and name, or its id alone for a field of a project the account does not see.",
          }),
        }),
      )
      .nullable()
      .meta({
        description: `The saved versions, oldest first. One that holds Markdown text has it as blocks too. ${placeHistoryOnly}`,
      }),
    hiddenVersions: hiddenVersionsSchema.nullable().meta({
      description: `true when versions are missing here, because they are from another place and the account may not see the history there. ${placeHistoryOnly}`,
    }),
  });

const boardContentShape = {
  content: boardFileSchema.nullable().meta({
    description: `An .excalidraw file, format version 2, with background and grid as they were with this content. It holds no bytes of images: customData.file names the file, which the list of files has as far as it is part of the export. An image whose file the account does not see has none there and ${HIDDEN_TARGET} as its fileId. Untrusted content, as its authors wrote it, also an address with the id of something the account does not see. null only with contentUnreadable.`,
  }),
  contentUnreadable: contentShape.contentUnreadable,
};
const exportedBoardSchema = boardSchema
  .pick({
    id: true,
    projectId: true,
    teamspaceId: true,
    name: true,
    updatedOn: true,
    createdOn: true,
  })
  .extend({
    ...placeShape,
    symbol: symbolField,
    links: exportedPageSchema.shape.links.meta({
      description:
        "What the board is linked with, in both directions, as far as the account sees the other end. Those of its elements follow a change of it after a few seconds.",
    }),
    hiddenLinks: exportedPageSchema.shape.hiddenLinks,
    ...boardContentShape,
    versions: z
      .array(boardVersionSchema.extend(boardContentShape))
      .nullable()
      .meta({
        description: `The saved versions, oldest first. ${placeHistoryOnly}`,
      }),
    hiddenVersions: exportedPageSchema.shape.hiddenVersions,
  });

const named = { id: z.uuid(), name: z.string() };
const templateFieldValue = z.object({
  id: z.uuid().meta({ description: "Of the field." }),
  type: z.enum(FIELD_TYPES),
  value: valueField,
});
const workflowDocument = z.record(z.string(), z.unknown()).nullable().meta({
  description:
    "The steps and connections, as GET /api/v1/workflows/{id} has them.",
});
const templateWorkflow = {
  name: z.string().meta({ description: "Empty for one without." }),
  published: workflowDocument,
  draft: workflowDocument,
};
const RULES_OF =
  "The published ones of workflows that are a trigger and a single action, in the form of the rules in the API.";
const WORKFLOWS_SINCE =
  "What is published and what was being changed, null for none. Missing in files of older versions.";

const exportedTemplatePlaceSchema = z.object({
  title: z.string(),
  symbol: symbolField,
  description: z.string(),
  catalogs: z
    .object({
      lists: z
        .object({ statuses: z.object(named), "task-types": z.object(named) })
        .nullable()
        .meta({
          description:
            "The lists that the project used. statuses and taskTypes are all active entries of them, in their order. null for a teamspace and for a template of an earlier version, which has only those that something in it names.",
        }),
      statuses: z.array(
        z.object({
          ...named,
          category: z.enum(STATUS_CATEGORIES),
          color: z.enum(COLORS),
          isDefaultDone: z.literal(true).optional().meta({
            description: "Only at the one that checking a task off sets.",
          }),
        }),
      ),
      labels: z.array(z.object({ ...named, color: z.enum(COLORS) })),
      taskTypes: z.array(z.object(named)),
      fields: z.array(
        z.object({
          ...named,
          description: z.string(),
          type: z.enum(FIELD_TYPES),
          isOwn: z
            .boolean()
            .meta({ description: "Whether it was of the project alone." }),
          options: z.array(
            z.object({
              ...named,
              color: z.enum(COLORS),
              icon: z.string().optional(),
            }),
          ),
        }),
      ),
    })
    .meta({
      description:
        "What the template names of the workspace, as it was when the template was saved.",
    }),
  folders: z.array(z.object({ ...named, parentId: z.uuid().nullable() })),
  files: z
    .array(z.object({ id: z.uuid(), folderId: z.uuid().nullable() }))
    .meta({ description: "Those of the file storage of the place." }),
  project: z
    .object({
      color: z.enum(COLORS).nullable(),
      webLinks: z.array(z.object({ label: z.string(), url: z.string() })),
      sharing: z.enum(PROJECT_SHARING),
      historyAccess: z.enum(PROJECT_HISTORY_ACCESS),
      hidesShortIds: z.boolean(),
      instructions: z.string(),
      sections: z.array(z.object(named)),
      bindings: z.array(
        z.object({
          fieldId: z.uuid(),
          target: z.enum(["task", "project"]),
          required: z.boolean(),
          alwaysShown: z.boolean(),
          defaultValue: valueField,
        }),
      ),
      values: z.array(templateFieldValue),
      views: z.array(
        z.object({
          name: z.string(),
          presentation: z.enum(PRESENTATIONS),
          options: z.record(z.string(), z.unknown()),
        }),
      ),
      rules: z
        .array(
          z.object({
            trigger: z.record(z.string(), z.unknown()),
            action: z.record(z.string(), z.unknown()),
          }),
        )
        .meta({ description: RULES_OF }),
      workflows: z
        .array(z.object(templateWorkflow))
        .optional()
        .meta({ description: WORKFLOWS_SINCE }),
    })
    .nullable()
    .meta({ description: "null for a teamspace." }),
});
const exportedTemplateBaseSchema = z.object({
  title: z.string(),
  symbol: symbolField,
  description: z.string(),
  timeZone: z
    .string()
    .nullable()
    .meta({ description: "null for the one that every new base has." }),
  tables: z
    .array(
      z.object({
        ...named,
        description: z.string(),
        fields: z.array(
          z.object({
            ...named,
            description: z.string(),
            type: z.enum(BASE_FIELD_TYPES),
            required: z.boolean(),
            defaultValue: valueField,
            format: z
              .object({
                kind: z.enum(["plain", "percent", "currency"]),
                currency: z.string().optional(),
              })
              .optional(),
            options: z
              .array(
                z.object({
                  ...named,
                  color: z.enum(COLORS),
                  icon: z.string().optional(),
                  active: z.boolean(),
                }),
              )
              .optional(),
            link: z
              .object({
                kind: z.enum(["entry", "task", "project", "page"]),
                multiple: z.boolean(),
                tableId: z.uuid().nullable().meta({
                  description:
                    "A table of the template, or of another base. null unless it links to entries.",
                }),
                otherId: z.uuid().nullable().meta({
                  description:
                    "The field of the other side in the template, null without one.",
                }),
              })
              .optional(),
            lookup: z
              .object({
                linkId: z.uuid(),
                aggregation: z.enum(LOOKUP_AGGREGATIONS),
                fieldId: z.uuid().nullable(),
              })
              .optional(),
            formula: z.string().optional().meta({
              description: "With {#id} in the place of each field.",
            }),
            label: z.string().optional().meta({ description: "Of a button." }),
          }),
        ),
        views: z.array(
          z.object({
            ...named,
            presentation: z.enum(BASE_VIEW_PRESENTATIONS),
            options: z.record(z.string(), z.unknown()),
          }),
        ),
      }),
    )
    .meta({
      description:
        "In their order. An id that is none of the template is one of the workspace.",
    }),
  diagram: z
    .array(z.object({ node: z.string(), x: z.int(), y: z.int() }))
    .meta({
      description:
        "Where the cards of the relations stand. node is the id of a table, or task, project or page.",
    }),
  rules: z
    .array(
      z.object({
        id: z.uuid().meta({ description: "Buttons of the apps name it." }),
        trigger: z.record(z.string(), z.unknown()),
        action: z.record(z.string(), z.unknown()),
      }),
    )
    .meta({
      description: `${RULES_OF} Empty for a token that does not have the level manage for bases.`,
    }),
  workflows: z
    .array(
      z.object({
        id: z.uuid().meta({ description: "Buttons of the apps name it." }),
        ...templateWorkflow,
      }),
    )
    .optional()
    .meta({
      description: `${WORKFLOWS_SINCE} Empty for a token that does not have the level manage for bases.`,
    }),
});
const exportedTemplateAppSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  symbol: symbolField,
  description: z.string(),
  document: z.record(z.string(), z.unknown()).meta({
    description:
      "Its pages and blocks in the format of the apps, with the ids of base and entries.",
  }),
});
const exportedTemplateTaskSchema = z.object({
  id: z.uuid(),
  parentId: z.uuid().nullable(),
  title: z.string(),
  description: z.string().meta({ description: "Markdown." }),
  labels: z.array(z.uuid()),
  type: z.uuid().nullable(),
  priority: z.enum(PRIORITIES),
  milestone: z.boolean(),
  fields: z.array(templateFieldValue),
  section: z
    .uuid()
    .nullable()
    .meta({ description: "One of the sections of place." }),
  blockedBy: z.array(z.uuid()),
  files: z.array(z.uuid()).meta({ description: "Attached ones." }),
  created: z.int().meta({
    description: "Orders the tasks by when the originals were made.",
  }),
});
const exportedTemplateEntrySchema = z.object({
  id: z.uuid(),
  tableId: z.uuid().meta({ description: "One of the tables of base." }),
  values: z.record(z.uuid(), valueField).meta({
    description: "By field id, never of people and dates.",
  }),
  links: z.record(z.uuid(), z.array(z.uuid())).meta({
    description:
      "By field id. Of a link with another side in the template only one of both has them. An id that is none of the template is one of the workspace.",
  }),
  files: z.record(z.uuid(), z.array(z.uuid())).meta({
    description: "By field id.",
  }),
  attached: z.array(z.uuid()).meta({
    description: "The files of the entry itself.",
  }),
  description: z.string().meta({ description: "Markdown." }),
});
const exportedTemplateSchema = templateSchema
  .pick({
    id: true,
    kind: true,
    name: true,
    description: true,
    createdByAgent: true,
    leavesOut: true,
    withEntries: true,
  })
  .extend({
    // None that comes with the app is in an export.
    createdBy: templateSchema.shape.createdBy.meta({
      description: "null when the account is gone.",
    }),
    createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
    savedAt: z.string().meta({
      description:
        "When its content was taken from the original, ISO 8601 in UTC.",
    }),
    partsUnreadable: z.boolean().meta({
      description:
        "true when a newer version of the app saved it, and then parts, apps and tasks are empty and place and base are null.",
    }),
    place: exportedTemplatePlaceSchema.nullable().meta({
      description:
        "What belongs to a project or teamspace itself. null for every other template.",
    }),
    base: exportedTemplateBaseSchema.nullable().meta({
      description: "The structure of a base. null for every other template.",
    }),
    apps: z.array(exportedTemplateAppSchema).meta({
      description:
        "The apps of a base in their order. Empty for every other template and for a token without the level manage for bases.",
    }),
    entries: z.array(exportedTemplateEntrySchema).meta({
      description:
        "The entries of a base, table by table in their order. Empty unless withEntries.",
    }),
    tasks: z.array(exportedTemplateTaskSchema).meta({
      description:
        "The tasks of a project in their order. They have no status, new ones begin in the first open one.",
    }),
    parts: z
      .array(
        z.object({
          id: z.uuid().meta({
            description:
              "Only of this template. The contents name each other by it.",
          }),
          kind: z
            .enum(["page", "board"])
            .meta({ description: "Of the part: one page or one board." }),
          parentId: z.uuid().nullable().meta({
            description: "The page above it, null for the topmost one.",
          }),
          title: z.string(),
          symbol: symbolField,
          labels: z.array(z.uuid()).nullable().meta({
            description: "Ids from the catalog labels. null for a board.",
          }),
          customFields: z.record(z.uuid(), valueField).nullable().meta({
            description:
              "Values by field id, never of people and dates. null for a board.",
          }),
          content: z
            .union([contentShape.content.unwrap(), boardFileSchema])
            .nullable()
            .meta({
              description:
                "The blocks of a page as those of the pages, a board as an .excalidraw file like those of the boards. null only with contentUnreadable.",
            }),
          contentUnreadable: contentShape.contentUnreadable,
        }),
      )
      .meta({ description: "Each page behind the one above it." }),
    files: z
      .array(
        z.object({
          id: z.uuid(),
          name: z.string(),
          contentType: z.string(),
          size: z.int().meta({ description: "In bytes." }),
          version: z.int(),
        }),
      )
      .meta({
        description:
          "Its own files, which the list of files does not have. The archive holds their contents.",
      }),
  });

const exportedFileSchema = fileSchema
  .pick({
    id: true,
    projectId: true,
    teamspaceId: true,
    baseId: true,
    folderId: true,
    name: true,
    contentType: true,
    size: true,
    sha256: true,
    scanStatus: true,
    finding: true,
    updatedOn: true,
  })
  .extend({
    version: z.int().meta({
      description:
        "Number of the version that all of this is about, the one the account can download.",
    }),
    ...placeShape,
    createdByGuest: fileSchema.shape.createdByGuest,
    updatedByGuest: fileSchema.shape.updatedByGuest,
    versions: z
      .array(
        fileSchema
          .pick({
            name: true,
            contentType: true,
            size: true,
            sha256: true,
            scanStatus: true,
          })
          .extend({
            number: z.int(),
            createdBy: personSchema.nullable(),
            createdByAgent: z.boolean().nullable(),
            createdByGuest: fileSchema.shape.createdByGuest,
            createdAt: z.iso.datetime().nullable(),
          }),
      )
      .nullable()
      .meta({
        description:
          "Every version that the virus scan has released, the current one included, oldest first. null unless the account may edit and see the history in the place. Who made a version and when is null for one from another place where the account may not see the history.",
      }),
  });

const exportedAgentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  responsible: personSchema.nullable().meta({
    description: "The member who is responsible for it, null without one.",
  }),
  places: z
    .array(
      z.object({
        id: z.uuid(),
        kind: z.enum(["project", "teamspace", "base"]),
        role: z.string().meta({ description: "Name of its role there." }),
      }),
    )
    .meta({
      description: "Its roles in the places that the account sees.",
    }),
  offeredProjects: z.array(z.uuid()).meta({
    description:
      "Of those, the projects in which everybody who edits a task can choose it.",
  }),
});

const exportedChatAuthorSchema = personSchema.extend({
  agent: z.object({ id: z.uuid(), tokenName: z.string() }).optional().meta({
    description:
      "Only when an agent did it: which one, tokenName being its name. id and name are then those of its account.",
  }),
});
const exportedChatReplySchema = z.object({
  id: z.uuid(),
  author: exportedChatAuthorSchema.nullable(),
  body: z.string().nullable().meta({
    description:
      "Markdown as its author wrote it, also where it names something the account does not see. Untrusted content. null once the message is deleted.",
  }),
  createdAt: z.iso.datetime(),
  editedAt: z.iso.datetime().nullable(),
  deletedAt: z.iso.datetime().nullable(),
  reactions: z.array(
    z.object({ emoji: z.string(), people: z.array(exportedChatAuthorSchema) }),
  ),
  mentions: z.array(personSchema).meta({
    description: "Whom the text mentions.",
  }),
  taskId: z.uuid().nullable().meta({
    description:
      "The task that was made from the message. null without one, and for one that the account does not see or that is not of the team.",
  }),
  files: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        contentType: z.string(),
        size: z.int(),
        scanStatus: fileSchema.shape.scanStatus,
      }),
    )
    .meta({
      description:
        "What it has attached, also while the virus scan has not released it. Those in the channel of a project or teamspace are in the list of files too, the others only here. An archive has the content of both below files/ID/.",
    }),
});
const chatMessagesField = z
  .array(
    exportedChatReplySchema.extend({
      replies: z.array(exportedChatReplySchema).meta({
        description: "The thread of the message, in its order.",
      }),
    }),
  )
  .meta({
    description:
      "In their order. A deleted one is still there, without its text. Those that the workspace no longer keeps are gone.",
  });
const chatPathField = z.string().optional().meta({
  description: "Only in an archive: where it has the same as Markdown.",
});
const exportedChatChannelSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["open", "private", "place"]).meta({
    description: "place: that of a project or teamspace.",
  }),
  general: z.boolean(),
  name: z.string(),
  description: z.string(),
  archived: z.boolean().meta({ description: "Itself or its place." }),
  place: z
    .object({ id: z.uuid(), kind: z.enum(["project", "teamspace"]) })
    .nullable(),
  path: chatPathField,
  messages: chatMessagesField,
});
const exportedDirectMessagesSchema = z.object({
  id: z.uuid(),
  person: personSchema.nullable().meta({
    description: "The other one of the two, null for an agent.",
  }),
  agent: z.object({ id: z.uuid(), name: z.string() }).nullable().meta({
    description: "The agent that the conversation is with, null for a person.",
  }),
  path: chatPathField,
  messages: chatMessagesField,
});

export const workspaceExportSchema = z.object({
  format: z.literal(WORKSPACE_EXPORT_FORMAT),
  formatVersion: z.literal(WORKSPACE_EXPORT_FORMAT_VERSION).meta({
    description:
      "Goes up when a member changes its meaning or goes away. New members can appear without that, ignore what you do not know.",
  }),
  asOf: z.iso.datetime().meta({
    description: "All content is as it was at this moment.",
  }),
  workspace: z.object({
    id: z.uuid(),
    name: z.string(),
    instructions: instructionsField,
    symbol: symbolField,
  }),
  exportedBy: personSchema.meta({
    description: "The account whose rights decided about the content.",
  }),
  agents: z.array(exportedAgentSchema).meta({
    description:
      "The agents that belong to the workspace itself, without their tokens: those with a role in a place that the account sees, and all of them for whoever manages the members.",
  }),
  notIncluded: z
    .object({
      projects: hiddenCount.meta({
        description:
          "Projects of the workspace that the account or its token does not see.",
      }),
      teamspaces: hiddenCount.meta({
        description:
          "Teamspaces of the workspace that the account or its token does not see.",
      }),
      bases: hiddenCount.meta({
        description:
          "Bases of the workspace that the account or its token does not see. Those in personal areas are not counted.",
      }),
      chatChannels: hiddenCount.nullable().meta({
        description:
          "Channels of the chat that the account does not read, private ones included, without those in the trash or switched off. Direct messages are not counted. null for a token, whatever its level for the chat.",
      }),
      directMessages: z.boolean().meta({
        description:
          "Whether direct messages are left out. In the export of a workspace always true, whether there are any or not: everybody gets the own ones with the export of the own personal area.",
      }),
    })
    .meta({ description: "What is missing, only as numbers." }),
  bases: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        path: z.string().optional().meta({
          description:
            "Only in an archive: where it has the document of the base. The paths of files in there count from the top of the archive.",
        }),
        document: baseExportSchema.optional().meta({
          description:
            "Only without an archive around it: the whole base as base.json of its own export. path of its files is where an archive has the content.",
        }),
      }),
    )
    .meta({
      description:
        "Every base of the team that the account sees, archived ones last.",
    }),
  catalogs: z.object(catalogs).meta({
    description:
      "The catalogs of the workspace, each in its order, inactive entries included. A status or task type names its list with listId.",
  }),
  entryLists: z
    .object({
      statuses: z.array(exportedListSchema),
      "task-types": z.array(exportedListSchema),
    })
    .meta({
      description:
        "The lists of statuses and of task types that the account sees, without those of projects in personal areas except in the export of the own one. A task can have a status or type of a list that is not here: its entry is in catalogs without the list, and nothing tells whose it is.",
    }),
  fields: z
    .array(
      fieldSchema.omit({ version: true }).extend({
        options: z
          .array(optionSchema.omit({ version: true }))
          .meta({ description: "In their order, inactive ones included." }),
      }),
    )
    .meta({
      description:
        "The definitions of the custom fields that the account sees, archived ones included.",
    }),
  projects: z
    .array(exportedProjectSchema)
    .meta({ description: "By id, archived ones included." }),
  teamspaces: z
    .array(
      teamspaceSchema
        .omit({ version: true, role: true })
        .extend({ symbol: symbolField }),
    )
    .meta({ description: "Archived ones last." }),
  tasks: z.array(exportedTaskSchema).meta({
    description:
      "Every task that the account sees in one of the projects, once, by id. Without those in the trash.",
  }),
  pages: z.array(exportedPageSchema).meta({
    description:
      "Every page of the projects and teamspaces, by id. Without those in the trash.",
  }),
  boards: z.array(exportedBoardSchema).meta({
    description:
      "Every board of the projects and teamspaces with its current content, by id. Without those in the trash and without the saved versions.",
  }),
  templates: z.array(exportedTemplateSchema).meta({
    description:
      "Every template of the workspace, by id. Empty for a guest, for a token that does not reach the whole workspace, and in the export of a personal area.",
  }),
  fileFolders: z
    .array(
      fileFolderSchema.omit({
        personalId: true,
        version: true,
        path: true,
      }),
    )
    .meta({
      description:
        "The folders for the files of the projects, teamspaces and bases, by id.",
    }),
  chatChannels: z.array(exportedChatChannelSchema).meta({
    description:
      "Every channel of the chat that the account reads, by name, archived ones included. Direct messages are never part of it. Empty for a token, whatever its level for the chat, and in the export of a personal area.",
  }),
  directMessages: z.array(exportedDirectMessagesSchema).optional().meta({
    description:
      "Only in the export of the own personal area: every own conversation in the workspace with a message in it, by name, hidden ones and those with an agent included. Empty for a token, whatever its level for the chat.",
  }),
  files: z.array(exportedFileSchema).meta({
    description:
      "Every file of the projects, teamspaces and bases, by id, without its content. Without those in the trash. The attachments of the tasks, the blocks of the pages, the elements of the boards and the entries of the bases tell where it is used.",
  }),
});

const ENDING =
  "it breaks off when the account loses access to something in it, when the reader stops reading for a minute";
const PLACES =
  "One export runs per account at a time, another one answers 429, and 503 when too many run for others, both with Retry-After.";
const EXPORT = "/api/v1/workspaces/{workspaceId}/export";

export const workspaceExportEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: EXPORT,
    right: "export",
    summary: "Download a workspace as JSON",
    description: `For every member of the workspace, with a session or a token. Contains what the account may read, a token only the places it reaches: rights to administer the workspace open no project. The document has the format ${WORKSPACE_EXPORT_FORMAT} in version ${WORKSPACE_EXPORT_FORMAT_VERSION}. It holds catalogs, the lists of statuses and task types, custom fields, projects, teamspaces, tasks with their comments, pages with their blocks, boards with their elements, bases as their own export has them, the symbols of the workspace, its projects, teamspaces, pages and boards, the folders for files, and files without their contents, which only the archive has. It holds the templates of the workspace too, for whoever sees them. It also holds the channels of the chat that the account reads, with their messages, threads and reactions, unless a token asks, whatever its level for the chat: with one it reads them over the API. The history and the earlier versions of a task, a page, a board or a file are only there for who may see them in its place, for a task in one of its projects. Otherwise they are null and the last change is a date without person and time. Of tasks, projects, fields and linked objects that the account does not see, a task, a page or a board tells the number at most. A text stays as it was written, also where somebody typed an id or an address into it. Personal areas with their projects and bases are not part of it, not even the own ones, and notIncluded does not count them. A link to a page, board or task there counts as hidden, like a task there that blocks another one or is its parent, and so does whatever in there an entry of a base leads to. What is in the trash is not part of it. notIncluded tells how many hidden projects, teamspaces, bases and channels are missing. Direct messages are never part of it, not even the own ones, and nothing tells whether there are any. Persons appear with id and name only, agents with the name of their token. All of it is one state of the database, changes during the download do not appear. The download is only complete when it ends as valid JSON: ${ENDING} and after an hour. ${PLACES}`,
    params: workspaceParamsSchema,
    limit: "exports",
    streamed: true,
    responses: { 200: workspaceExportSchema },
    errors: [503],
  },
  {
    method: "GET",
    path: `${EXPORT}/archive`,
    right: "export",
    summary: "Download a workspace with its files as a ZIP",
    description: `The same document as export.json, with the bases before it and followed by its boards, its channels as Markdown and the contents of its files. bases/ has a JSON per base in the open format for one, which the document names with its path instead of holding it, and beside it a folder with a CSV per table, as in the export of a base alone. The files that entries name are among the files of the archive. Each board is the only entry in the folder boards/{id}/, as an .excalidraw file with the content that the document has too. chat/ has each channel as a Markdown file with all that was written in it, at the path that the document names. The content of a file is the only entry in the folder files/{id}/, with the id from the list of files, and is the version named there, or with the id that a message or a template names. Its name comes from the file but may differ from it. Contents of files follow, under the conditions of a normal download at that moment. missing.json comes last and names every file without its content and every board as { files: [{ id, version, reason }], boards: [{ id, reason }] }: blocked by the virus scan, replaced by a newer version when the account may not read earlier ones, unavailable when it was deleted or withdrawn meanwhile, or incomplete when the archive has fewer or more bytes of it than it should. A board is only missing as unreadable, when its stored content is broken. Two empty lists mean that all are there. The archive may need ZIP64. The download is only complete when the archive ends with its directory: ${ENDING}, when the bases, the document, the boards and the channels take an hour and when the files take 12 hours. ${PLACES} Until its bases, document, boards and channels are written an archive also counts as an export as JSON, after that only as an archive, of which a few run at a time.`,
    params: workspaceParamsSchema,
    limit: "exports",
    responses: { 200: "binary" },
    errors: [503],
  },
];
