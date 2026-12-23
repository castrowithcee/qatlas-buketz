import { z } from "zod";
import { CATALOGS, type Catalog } from "@/lib/catalogs/rules";
import {
  WORKSPACE_EXPORT_FORMAT,
  WORKSPACE_EXPORT_FORMAT_VERSION,
} from "@/lib/export/workspace-format";
import type { Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import { fieldSchema, optionSchema, projectFieldSchema } from "./felder";
import { catalogContracts } from "./kataloge";
import { teamspaceSchema } from "./projektwissen";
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
});

export const workspaceExportEndpoint: Endpoint = {
  method: "GET",
  path: "/api/v1/workspaces/{workspaceId}/export",
  summary: "Download a workspace as JSON",
  description: `For every member of the workspace, with a session or a token. Contains what the account may read, a token only the places it reaches: rights to administer the workspace open no project. The document has the format ${WORKSPACE_EXPORT_FORMAT} in version ${WORKSPACE_EXPORT_FORMAT_VERSION}. It holds catalogs, custom fields, projects and teamspaces. Bases and what is in the trash are not part of it, notIncluded tells how many bases, hidden projects and hidden teamspaces are missing. Persons appear with id and name only. All of it is one state of the database, changes during the download do not appear. The download is only complete when it ends as valid JSON: it breaks off when the account loses access to something in it, when the reader stops reading for a minute and after 30 minutes. One export runs per account at a time, another one answers 429, and 503 when too many run for others, both with Retry-After.`,
  params: workspaceParamsSchema,
  limit: "exports",
  streamed: true,
  responses: { 200: workspaceExportSchema },
  errors: [503],
};
