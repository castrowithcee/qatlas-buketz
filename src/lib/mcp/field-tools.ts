import { encode } from "@toon-format/toon";
import { z } from "zod";
import type { ApiErrorBody } from "@/lib/api/errors";
import { MAX_NEW_OPTIONS } from "@/lib/api/endpoints/felder";
import { COLORS } from "@/lib/catalogs/rules";
import { FIELD_TYPES } from "@/lib/fields/value";
import { ApiRefusal, type Api } from "./api";
import { id, type Named, type Row } from "./params";
import { defineTool, type Tool } from "./tool";
import { answer } from "./write-tools";

/** Custom fields of tasks with their options, and labels. Each call is one write of the API. */

/**
 * What belongs to the workspace takes no level of an area, only a token that may change something. A field of a project
 * takes more, which its endpoint asks for.
 */
const ANY_CHANGE = {
  projects: "comment",
  knowledge: "comment",
  bases: "comment",
} as const;

const name = z.string().min(1).max(100).optional();
const color = z.enum(COLORS).optional();
const version = z.int().min(1).optional();

const refuse = (message: string) =>
  new ApiRefusal(400, { code: "invalid_request", message, next: message });

/** Refuses what a call sends beside what it is for, which would be dropped without a word. */
function only(input: Row, what: string, allowed: string[]) {
  const extra = Object.entries(input)
    .filter(([key, value]) => value !== undefined && !allowed.includes(key))
    .map(([key]) => key);
  if (extra.length > 0) {
    throw refuse(`${what} takes no ${extra.join(", ")}.`);
  }
}

function needsChange(
  what: string,
  read: number | undefined,
  values: unknown[],
): asserts read is number {
  if (values.every((value) => value === undefined)) {
    throw refuse(`Say what to change of the ${what}.`);
  }
  if (read === undefined) {
    throw refuse(
      `A change of a ${what} needs version, see describe_workspace with versions.`,
    );
  }
}

const idAndVersion = (what: string, row: Row) =>
  answer(what, row, ["id", "version"]);

type NewOption = { name: string; color?: (typeof COLORS)[number] };

/** All in one transaction: an atomic group of the batch. */
async function addOptions(
  api: Api,
  workspaceId: string,
  fieldId: string,
  options: NewOption[],
) {
  const path = `/api/v1/workspaces/${workspaceId}/fields/${fieldId}/options`;
  const { results } = await api.read<{
    results: { status: number; body: Row & ApiErrorBody }[];
  }>("writeBatch", {
    body: {
      operations: [
        {
          atomic: true,
          operations: options.map((body) => ({ method: "POST", path, body })),
        },
      ],
    },
  });
  // In a group that failed, the others only say that they were taken back.
  const failed = results
    .filter(({ status }) => status >= 300)
    .sort(
      (a, b) =>
        Number(a.body.error.code === "group_rolled_back") -
        Number(b.body.error.code === "group_rolled_back"),
    )[0];
  if (failed) throw new ApiRefusal(failed.status, failed.body.error);
  return {
    text: encode({
      options: results.map(({ body: { id, name } }) => ({ id, name })),
    }),
  };
}

const saveField = defineTool({
  name: "save_field",
  title: "Create or change a custom field",
  effect: "destructive",
  needs: ANY_CHANGE,
  description:
    "Custom fields of tasks and pages, one thing per call. Without field: creates a field from name, type and for a choice options, all or nothing. With project it is added to the tasks there and belongs to that project alone, unless shared. With field: name or archived changes it. option with name, color or active changes that option. options adds options. project alone adds the field to the tasks of that project. Changes need version. A field of the workspace needs the permission to manage its catalogs and two-factor authentication, one of a project the permission to manage the project.",
  input: z.strictObject({
    workspace: z.uuid().optional().meta({
      description:
        "Id of the workspace. Not needed for a new field in project.",
    }),
    project: z.uuid().optional().meta({
      description: "Id of the project whose tasks get the field.",
    }),
    shared: z.boolean().optional().meta({
      description:
        "New field with project: true makes it one of the workspace.",
    }),
    field: z
      .uuid()
      .optional()
      .meta({ description: "Id of an existing field." }),
    option: z.uuid().optional().meta({
      description: "Id of the option of field to change.",
    }),
    version: version.meta({
      description:
        "Version of the field, or of option, see describe_workspace with versions.",
    }),
    name: name.meta({ description: "Name, or new name, of field or option." }),
    type: z.enum(FIELD_TYPES).optional().meta({
      description: "Type of a new field.",
    }),
    options: z
      .array(z.strictObject({ name: z.string().min(1).max(100), color }))
      .min(1)
      .max(MAX_NEW_OPTIONS)
      .optional()
      .meta({
        description:
          "Options of a new single_select or multi_select field, or those to add to field, in this order. Colors default to gray.",
      }),
    color: color.meta({ description: "New color of option." }),
    active: z.boolean().optional().meta({
      description: "false deactivates option, true brings it back.",
    }),
    archived: z.boolean().optional().meta({
      description: "true archives field, false brings it back.",
    }),
  }),
  run: async (api, input) => {
    const { project, field, option, options, version } = input;
    const ofWorkspace = () => {
      if (input.workspace === undefined) throw refuse("workspace is missing.");
      return input.workspace;
    };

    if (field === undefined) {
      only(input, "A new field", [
        ...["workspace", "project", "shared", "name", "type", "options"],
      ]);
      if (input.name === undefined || input.type === undefined) {
        throw refuse("A new field needs name and type.");
      }
      let workspaceId = input.workspace;
      if (workspaceId === undefined) {
        if (project === undefined) throw refuse("workspace is missing.");
        ({ workspaceId } = await api.read<{ workspaceId: string }>(
          "readProject",
          { params: { projectId: project }, query: { fields: "workspaceId" } },
        ));
      }
      const made = await api.read<Row & { options?: Named[] }>(
        "createTaskField",
        {
          params: { workspaceId },
          body: {
            name: input.name,
            type: input.type,
            projectId: input.shared ? null : (project ?? null),
            addToProject: project,
            options,
            uniqueName: true,
          },
        },
      );
      return {
        text: encode({
          field: { id: made.id, version: made.version },
          ...(made.options && {
            options: made.options.map(({ id, name }) => ({ id, name })),
          }),
        }),
      };
    }

    if (option !== undefined) {
      only(input, "A change of an option", [
        ...["workspace", "field", "option", "version"],
        ...["name", "color", "active"],
      ]);
      const { name, color, active } = input;
      needsChange("option", version, [name, color, active]);
      return idAndVersion(
        "option",
        await api.read("changeTaskFieldOption", {
          params: {
            workspaceId: ofWorkspace(),
            fieldId: field,
            optionId: option,
          },
          body: { version, name, color, active },
        }),
      );
    }
    if (options !== undefined) {
      only(input, "Adding options", ["workspace", "field", "options"]);
      return addOptions(api, ofWorkspace(), field, options);
    }
    if (project !== undefined) {
      only(input, "Adding a field to a project", [
        ...["workspace", "field", "project"],
      ]);
      const added = await api.read("addProjectField", {
        params: { projectId: project },
        body: { fieldId: field },
      });
      return answer("added", added, ["fieldId"]);
    }
    only(input, "A change of a field", [
      ...["workspace", "field", "version", "name", "archived"],
    ]);
    const { name, archived } = input;
    needsChange("field", version, [name, archived]);
    return idAndVersion(
      "field",
      await api.read("changeTaskField", {
        params: { workspaceId: ofWorkspace(), fieldId: field },
        body: { version, name, archived },
      }),
    );
  },
});

const saveLabel = defineTool({
  name: "save_label",
  title: "Create or change a label",
  effect: "destructive",
  needs: ANY_CHANGE,
  description:
    "Without label: creates a label of tasks and pages from name and color. With label: changes name, color or active, which needs version. Needs the permission to manage the catalogs of the workspace and two-factor authentication.",
  input: z.strictObject({
    workspace: id("Id of the workspace."),
    label: z.uuid().optional().meta({ description: "Id of the label." }),
    version: version.meta({
      description: "Version of label, see describe_workspace with versions.",
    }),
    name: name.meta({ description: "Name, or new name." }),
    color: color.meta({ description: "Default of a new one: gray." }),
    active: z.boolean().optional().meta({
      description: "false deactivates label, true brings it back.",
    }),
  }),
  run: async (api, { workspace, label, version, ...values }) => {
    const params = { workspaceId: workspace, catalog: "labels" };
    if (label === undefined) {
      only({ version, active: values.active }, "A new label", []);
      if (values.name === undefined) throw refuse("A new label needs name.");
      return idAndVersion(
        "label",
        await api.read("createCatalogEntry", {
          params,
          body: {
            name: values.name,
            color: values.color ?? "gray",
            uniqueName: true,
          },
        }),
      );
    }
    needsChange("label", version, Object.values(values));
    return idAndVersion(
      "label",
      await api.read("changeCatalogEntry", {
        params: { ...params, entryId: label },
        body: { version, ...values },
      }),
    );
  },
});

export const FIELD_TOOLS: Tool[] = [saveField, saveLabel];
