import { z } from "zod";
import { COLORS, STATUS_CATEGORIES, type Catalog } from "@/lib/catalogs/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { workspaceParamsSchema } from "./zugriff";

const nameField = z
  .string()
  .meta({ description: "1 to 100 characters after trimming." });
const categoryField = z.enum(STATUS_CATEGORIES).meta({
  description: "What the status means for a task. It never changes.",
});
const colorField = z
  .enum(COLORS)
  .meta({ description: "A named color, its look depends on the theme." });

const entrySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  active: z.boolean().meta({
    description:
      "An inactive entry stays readable where it is used, but cannot be chosen for new objects.",
  }),
  version: z.int().meta({ description: "Needed to change the entry." }),
});

const creationSchema = z.strictObject({ name: nameField });

const changeFields = {
  version: versionField,
  name: nameField.optional(),
  active: z.boolean().optional().meta({
    description: "false deactivates the entry, true brings it back.",
  }),
  after: z.uuid().nullable().optional().meta({
    description:
      "Moves the entry directly behind the one with this id, null moves it to the front.",
  }),
};

function changeSchema<S extends z.ZodRawShape>(own: S) {
  return z
    .strictObject({ ...changeFields, ...own })
    .refine(
      (change) =>
        Object.entries(change).some(
          ([key, value]) => key !== "version" && value !== undefined,
        ),
      "Send at least one change besides 'version'.",
    );
}

const ENTRY_FIELDS = ["id", "name", "active", "version"] as const;
const ENTRY_CORE_FIELDS = ["id", "name", "active"] as const;

/** The page types are deprecated, see src/lib/pages/page-types.ts. */
export type ApiCatalog = Catalog | "page-types";

/** What is particular to a catalog. The route handlers read their schemas from here. */
export const catalogContracts = {
  statuses: {
    title: "statuses",
    one: "status",
    entry: entrySchema.extend({
      category: categoryField,
      color: colorField,
      isDefaultDone: z.boolean().meta({
        description:
          "The one status of the workspace that the checkbox of a task sets.",
      }),
    }),
    fields: [...ENTRY_FIELDS, "category", "isDefaultDone", "color"],
    coreFields: [...ENTRY_CORE_FIELDS, "category", "color"],
    creation: creationSchema.extend({
      category: categoryField,
      color: colorField.optional().meta({
        description:
          "A named color, its look depends on the theme. Without it one is picked: green for done, gray for discarded, and for open gray, blue or orange by how many active open statuses there are already.",
      }),
    }),
    change: changeSchema({
      color: colorField.optional(),
      isDefaultDone: z.literal(true).optional().meta({
        description:
          "Makes this active status of the category done the one the checkbox sets, instead of the previous one.",
      }),
    }),
  },
  "task-types": {
    title: "task types",
    one: "task type",
    entry: entrySchema,
    fields: [...ENTRY_FIELDS],
    coreFields: [...ENTRY_CORE_FIELDS],
    creation: creationSchema,
    change: changeSchema({}),
  },
  labels: {
    title: "labels",
    one: "label",
    entry: entrySchema.extend({ color: colorField }),
    fields: [...ENTRY_FIELDS, "color"],
    coreFields: [...ENTRY_CORE_FIELDS, "color"],
    creation: creationSchema.extend({
      color: colorField,
      uniqueName: z.boolean().optional().meta({
        description:
          "true: 409 instead of a second label of this name, inactive ones included.",
      }),
    }),
    change: changeSchema({ color: colorField.optional() }),
  },
  "page-types": {
    title: "page types",
    one: "page type",
    entry: entrySchema,
    fields: [...ENTRY_FIELDS],
    coreFields: [...ENTRY_CORE_FIELDS],
    creation: creationSchema,
    change: changeSchema({}),
  },
  "project-statuses": {
    title: "project statuses",
    one: "project status",
    entry: entrySchema.extend({ color: colorField }),
    fields: [...ENTRY_FIELDS, "color"],
    coreFields: [...ENTRY_CORE_FIELDS, "color"],
    creation: creationSchema.extend({ color: colorField }),
    change: changeSchema({ color: colorField.optional() }),
  },
} satisfies Record<
  ApiCatalog,
  {
    title: string;
    one: string;
    entry: z.ZodObject;
    fields: string[];
    coreFields: string[];
    creation: z.ZodObject;
    change: z.ZodType;
  }
>;

export const catalogEntryParamsSchema = workspaceParamsSchema.extend({
  entryId: z.uuid(),
});

export const katalogeEndpoints: Endpoint[] = (
  Object.keys(catalogContracts) as ApiCatalog[]
).flatMap((catalog): Endpoint[] => {
  const { title, one, entry, fields, coreFields, creation, change } =
    catalogContracts[catalog];
  const path = `/api/v1/workspaces/{workspaceId}/catalogs/${catalog}`;
  const isPageTypes = catalog === "page-types";
  const replaced: Pick<Endpoint, "deprecated"> = isPageTypes
    ? { deprecated: true }
    : {};
  const instead = isPageTypes
    ? "Use the catalog labels: pages have labels instead of one type. Every label is here as a page type, with an ID of its own when it once was one, and in front the one of pages without a label. "
    : "";
  return [
    {
      ...replaced,
      method: "GET",
      path,
      summary: `The ${title} of a workspace`,
      description: `${instead}For every member of the workspace, in the order of the catalog, inactive ones included. Paged with limit and cursor. Without fields only ${coreFields.join(", ")} are returned.`,
      params: workspaceParamsSchema,
      query: listQuery(fields, coreFields),
      responses: {
        200: z.object({
          data: z.array(entry.partial()),
          nextCursor: z.string().nullable().meta({
            description: "Cursor of the next page, null on the last page.",
          }),
        }),
      },
    },
    {
      ...replaced,
      method: "POST",
      path,
      summary: `Add a ${one}`,
      description: `${instead}Needs the permission to manage the catalogs of the workspace and an account with two-factor authentication. The new entry is active and the last in the order.`,
      params: workspaceParamsSchema,
      body: creation,
      responses: { 201: entry },
      ...(catalog === "labels" && { errors: [409] }),
    },
    {
      ...replaced,
      method: "PATCH",
      path: `${path}/{entryId}`,
      summary: `Change a ${one}`,
      description:
        `${instead}Renames, moves, deactivates or reactivates, needs the same as adding. Entries cannot be deleted. Returns the changed entry with its new version.` +
        (catalog === "statuses"
          ? " 409 conflict: the last active status of the category open and the status the checkbox sets cannot be deactivated."
          : ""),
      params: catalogEntryParamsSchema,
      body: change,
      responses: { 200: entry },
      versioned: true,
    },
  ];
});
