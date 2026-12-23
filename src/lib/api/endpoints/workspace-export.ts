import { z } from "zod";
import { CATALOGS, type Catalog } from "@/lib/catalogs/rules";
import {
  WORKSPACE_EXPORT_FORMAT,
  WORKSPACE_EXPORT_FORMAT_VERSION,
} from "@/lib/export/workspace-format";
import type { Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import {
  commentSchema,
  historyEntrySchema,
  taskSchema,
  versionSchema,
} from "./aufgaben";
import { fieldSchema, optionSchema, projectFieldSchema } from "./felder";
import { catalogContracts } from "./kataloge";
import { teamspaceSchema } from "./projektwissen";
import { linkSchema } from "./verweise";
import { projectSchema, workspaceParamsSchema } from "./zugriff";

/** The format of the export of a workspace. src/lib/export/workspace-lists.ts writes its lists. */

const personSchema = z.object({ id: z.uuid(), name: z.string() });
const valueWithPerson = z.union([valueField, personSchema]);
const hiddenCount = z.int().min(0);

// The entries of the lists of the API, without the versions, which only a change needs.
const catalogs = Object.fromEntries(
  CATALOGS.map((name) => [
    name,
    z.array(
      (catalogContracts[name].entry as z.ZodObject).omit({ version: true }),
    ),
  ]),
) as Record<Catalog, z.ZodArray<z.ZodObject>>;

const exportedProjectSchema = projectSchema
  .omit({ version: true, role: true, progress: true })
  .extend({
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
          .pick({ id: true, fieldId: true, target: true, required: true })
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
    title: true,
    status: true,
    type: true,
    priority: true,
    milestone: true,
    labels: true,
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
    links: z.array(linkSchema.omit({ title: true })).meta({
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

export const workspaceExportSchema = z.object({
  format: z.literal(WORKSPACE_EXPORT_FORMAT),
  formatVersion: z.literal(WORKSPACE_EXPORT_FORMAT_VERSION).meta({
    description:
      "Goes up when a member changes its meaning or goes away. New members can appear without that, ignore what you do not know.",
  }),
  asOf: z.iso.datetime().meta({
    description: "All content is as it was at this moment.",
  }),
  workspace: z.object({ id: z.uuid(), name: z.string() }),
  exportedBy: personSchema.meta({
    description: "The account whose rights decided about the content.",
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
          "All bases of the workspace, also those that the account sees: this format does not contain bases.",
      }),
    })
    .meta({ description: "What is missing, only as numbers." }),
  catalogs: z.object(catalogs).meta({
    description:
      "The catalogs of the workspace, each in its order, inactive entries included.",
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
    .array(teamspaceSchema.omit({ version: true, role: true }))
    .meta({ description: "Archived ones last." }),
  tasks: z.array(exportedTaskSchema).meta({
    description:
      "Every task that the account sees in one of the projects, once, by id. Without those in the trash.",
  }),
});

export const workspaceExportEndpoint: Endpoint = {
  method: "GET",
  path: "/api/v1/workspaces/{workspaceId}/export",
  summary: "Download a workspace as JSON",
  description: `For every member of the workspace, with a session or a token. Contains what the account may read, a token only the places it reaches: rights to administer the workspace open no project. The document has the format ${WORKSPACE_EXPORT_FORMAT} in version ${WORKSPACE_EXPORT_FORMAT_VERSION}. It holds catalogs, custom fields, projects, teamspaces and tasks with their comments. The history and the earlier versions of a task are only there for who may see them in one of its projects, otherwise they are null and the last change is a date without person and time. Of tasks, projects, fields and linked objects that the account does not see, a task tells the number at most. Bases and what is in the trash are not part of it, notIncluded tells how many bases, hidden projects and hidden teamspaces are missing. Persons appear with id and name only, agents with the name of their token. All of it is one state of the database, changes during the download do not appear. The download is only complete when it ends as valid JSON: it breaks off when the account loses access to something in it, when the reader stops reading for a minute and after 30 minutes. One export runs per account at a time, another one answers 429, and 503 when too many run for others, both with Retry-After.`,
  params: workspaceParamsSchema,
  limit: "exports",
  streamed: true,
  responses: { 200: workspaceExportSchema },
  errors: [503],
};
