import { z } from "zod";
import {
  COLORS,
  LISTED_CATALOGS,
  STATUS_CATEGORIES,
  type Catalog,
  type ListedCatalog,
} from "@/lib/catalogs/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { projectParamsSchema, workspaceParamsSchema } from "./zugriff";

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

/** What a status or type has besides, as both are in lists. */
const listedEntry = {
  listId: z.uuid().meta({
    description:
      "The list it is in. Every project uses one list, see /projects/{projectId}/catalogs.",
  }),
};
const listedCreation = {
  listId: z.uuid().optional().meta({
    description:
      "The list it goes into. Without it the default list of the workspace.",
  }),
};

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
const isDefaultDoneField = z.boolean().meta({
  description: "The one status of its list that the checkbox of a task sets.",
});

/** The page types are deprecated, see src/lib/pages/page-types.ts. */
export type ApiCatalog = Catalog | "page-types";

/** What is particular to a catalog. The route handlers read their schemas from here. */
export const catalogContracts = {
  statuses: {
    title: "statuses",
    one: "status",
    entry: entrySchema.extend({
      ...listedEntry,
      category: categoryField,
      color: colorField,
      isDefaultDone: isDefaultDoneField,
    }),
    fields: [...ENTRY_FIELDS, "listId", "category", "isDefaultDone", "color"],
    coreFields: [...ENTRY_CORE_FIELDS, "listId", "category", "color"],
    creation: creationSchema.extend({
      ...listedCreation,
      category: categoryField,
      color: colorField.optional().meta({
        description:
          "A named color, its look depends on the theme. Without it one is picked: green for done, gray for discarded, and for open gray, blue or orange by how many active open statuses its list has already.",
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
    entry: entrySchema.extend(listedEntry),
    fields: [...ENTRY_FIELDS, "listId"],
    coreFields: [...ENTRY_CORE_FIELDS, "listId"],
    creation: creationSchema.extend(listedCreation),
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

/** What takes the place of a deleted entry. */
export const entryDeletionQueries = {
  statuses: z.strictObject({
    replaceWith: z.uuid().optional().meta({
      description:
        "Another active status of the same category and list. Every task that has the deleted one gets it instead, also in the trash and where the account does not see it.",
    }),
  }),
  "task-types": z.strictObject({
    replaceWith: z
      .union([z.uuid(), z.literal("none")])
      .optional()
      .meta({
        description:
          "Another active type of the same list, or none for no type. Every task that has the deleted one gets it instead, also in the trash and where the account does not see it.",
      }),
  }),
} satisfies Record<ListedCatalog, z.ZodType>;
const deletedEntrySchema = z.object({
  deleted: z.boolean().meta({
    description:
      "false: something still has or names the entry, so it was deactivated and stays readable there.",
  }),
  version: z.int().nullable().meta({
    description: "Of a deactivated entry, needed to change it. Otherwise null.",
  }),
});

export const LIST_FIELDS = [
  "id",
  "name",
  "projectId",
  "isDefault",
  "projects",
  "version",
];
export const LIST_CORE_FIELDS = ["id", "name", "projectId"];

const listSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  projectId: z.uuid().nullable().meta({
    description:
      "The only project that can use it, null for a list of the workspace.",
  }),
  isDefault: z.boolean().meta({
    description:
      "New projects begin with it. One list of each kind in a workspace is, never one of a single project.",
  }),
  projects: z.array(z.uuid()).meta({
    description: "The projects you see that use it.",
  }),
  version: z.int().meta({ description: "Needed to change the list." }),
});
export const listCreationSchema = z.strictObject({
  name: nameField,
  projectId: z.uuid().optional().meta({
    description:
      "Makes it a list of this project alone, which uses it from then on. Without it the list belongs to the workspace.",
  }),
  copyOf: z.uuid().optional().meta({
    description:
      "The list whose active entries it begins with. Without it a list of the workspace begins with the template of a new workspace, and one of a project with everything in the list that it used so far: then nothing but the ids of the statuses or types changes for its tasks.",
  }),
});
export const listChangeSchema = z
  .strictObject({
    version: versionField,
    name: nameField.optional(),
    isDefault: z.literal(true).optional().meta({
      description:
        "Makes it the list that new projects begin with, instead of the previous one. Projects that exist keep theirs. A list that a project has for itself becomes one of the workspace with that, which the project goes on using.",
    }),
  })
  .refine(
    ({ name, isDefault }) => name !== undefined || isDefault !== undefined,
    "Send 'name', 'isDefault' or both.",
  );
export const listParamsSchema = workspaceParamsSchema.extend({
  listId: z.uuid(),
});

const MANAGES_LIST =
  "A list of the workspace needs the permission to manage its catalogs and an account with two-factor authentication, one of a single project the permission to manage that project.";

const listEndpoints = LISTED_CATALOGS.flatMap((catalog): Endpoint[] => {
  const { title } = catalogContracts[catalog];
  const path = `/api/v1/workspaces/{workspaceId}/catalogs/${catalog}/lists`;
  return [
    {
      method: "GET",
      path,
      summary: `The lists of ${title} of a workspace`,
      description: `Every project uses one of these lists for its tasks. For every member of the workspace: its own lists with the default one in front, which new projects begin with, then those that single projects you see have for themselves. Paged with limit and cursor. Without fields only ${LIST_CORE_FIELDS.join(", ")} are returned, projects tells who uses a list.`,
      params: workspaceParamsSchema,
      query: listQuery(LIST_FIELDS, LIST_CORE_FIELDS),
      responses: {
        200: z.object({
          data: z.array(listSchema.partial()),
          nextCursor: z.string().nullable().meta({
            description: "Cursor of the next page, null on the last page.",
          }),
        }),
      },
    },
    {
      method: "POST",
      path,
      summary: `Add a list of ${title}`,
      description: `${MANAGES_LIST} It begins with entries, which then change like all others of the catalog.`,
      params: workspaceParamsSchema,
      body: listCreationSchema,
      responses: { 201: listSchema },
    },
    {
      method: "PATCH",
      path: `${path}/{listId}`,
      summary: `Change a list of ${title}`,
      description: `Renames it or makes it the default list of the workspace. ${MANAGES_LIST} Making one of a single project the default needs both. Returns the list with its new version.`,
      params: listParamsSchema,
      body: listChangeSchema,
      responses: { 200: listSchema },
      versioned: true,
    },
    {
      method: "DELETE",
      path: `${path}/{listId}`,
      right: "delete",
      summary: `Delete a list of ${title}`,
      description: `${MANAGES_LIST} For good, with its entries. A project that uses a list of the workspace keeps it as its own, with every name and category: one project the list itself, each other one a copy with ids of its own, which its tasks, rules and saved views name from then on. When the default list goes, the oldest other one of the workspace becomes it. 409 conflict: a workspace keeps one list, and a project gives up its own one only after it uses another.`,
      params: listParamsSchema,
      responses: { 204: null },
      errors: [409],
      versioned: true,
    },
  ];
});

const appliedSchema = (entry: z.ZodRawShape) =>
  z.object({
    listId: z.uuid(),
    listName: z.string(),
    isOwn: z
      .boolean()
      .meta({ description: "The project has the list for itself." }),
    entries: z
      .array(z.object({ id: z.uuid(), name: z.string(), ...entry }))
      .meta({ description: "The active ones in their order." }),
  });
const projectCatalogsSchema = z.object({
  version: z
    .int()
    .meta({ description: "Of the project, needed to change its lists." }),
  statuses: appliedSchema({
    category: categoryField,
    color: colorField,
    isDefaultDone: isDefaultDoneField,
  }),
  taskTypes: appliedSchema({}),
});
export const projectListsSchema = z
  .strictObject({
    version: versionField,
    statusListId: z.uuid().optional(),
    typeListId: z.uuid().optional(),
    statusMapping: z.record(z.uuid(), z.uuid()).optional().meta({
      description:
        "Only with statusListId. By the id of a status in the list that the project uses so far, the active one of the new list that its tasks get. Both have the same category. Only when the new list has no active discarded status, a discarded one becomes the one with isDefaultDone.",
    }),
    typeMapping: z.record(z.uuid(), z.uuid().nullable()).optional().meta({
      description:
        "Only with typeListId. The same for the types, null leaves the tasks without one.",
    }),
  })
  .refine(
    (change) =>
      change.statusListId !== undefined || change.typeListId !== undefined,
    "Send 'statusListId', 'typeListId' or both.",
  )
  .refine(
    (change) =>
      (!change.statusMapping || change.statusListId !== undefined) &&
      (!change.typeMapping || change.typeListId !== undefined),
    "Send 'statusMapping' only with 'statusListId' and 'typeMapping' only with 'typeListId'.",
  );

const projectEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/projects/{projectId}/catalogs",
    summary: "The statuses and task types that apply in a project",
    description:
      "For whoever sees the project: what can be chosen for the tasks that were created there. A task in several projects goes by where it was created.",
    params: projectParamsSchema,
    responses: { 200: projectCatalogsSchema },
  },
  {
    method: "PATCH",
    path: "/api/v1/projects/{projectId}/catalogs",
    summary: "Give a project other lists of statuses or task types",
    description:
      "Needs the permission to manage the project. Takes lists of the workspace and those that the project has for itself. Every task that was created there, also in the trash, gets what statusMapping and typeMapping say. A status they do not name becomes the one of the same name and category, otherwise the first of that category, and such a type the one of the same name or none. That is in the history of the tasks, but no webhook, rule or notification is set off. Rules and saved views keep the ids they name. Returns what applies now.",
    params: projectParamsSchema,
    body: projectListsSchema,
    responses: { 200: projectCatalogsSchema },
    versioned: true,
  },
];

const entryEndpoints: Endpoint[] = (
  Object.keys(catalogContracts) as ApiCatalog[]
).flatMap((catalog): Endpoint[] => {
  const { title, one, entry, fields, coreFields, creation, change } =
    catalogContracts[catalog];
  const path = `/api/v1/workspaces/{workspaceId}/catalogs/${catalog}`;
  const isPageTypes = catalog === "page-types";
  const isListed = (LISTED_CATALOGS as readonly string[]).includes(catalog);
  const ofProject = isListed
    ? " In a list that one project has for itself it needs the permission to manage that project instead."
    : "";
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
      description: `${instead}For every member of the workspace, ${isListed ? "list by list as far as you see them, the default one in front, each in its order" : "in the order of the catalog"}, inactive ones included. Paged with limit and cursor. Without fields only ${coreFields.join(", ")} are returned.`,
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
      description: `${instead}Needs the permission to manage the catalogs of the workspace and an account with two-factor authentication.${ofProject} The new entry is active and the last in the order.`,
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
        `${instead}Renames, moves, deactivates or reactivates, needs the same as adding.${isListed ? "" : " An entry cannot be deleted."} Returns the changed entry with its new version.` +
        (catalog === "statuses"
          ? " 409 conflict: the last active status of the category open in a list and the status the checkbox sets cannot be deactivated."
          : ""),
      params: catalogEntryParamsSchema,
      body: change,
      responses: { 200: entry },
      versioned: true,
    },
  ];
});

const deletionEndpoints = LISTED_CATALOGS.map((catalog): Endpoint => {
  const { one } = catalogContracts[catalog];
  return {
    method: "DELETE",
    path: `/api/v1/workspaces/{workspaceId}/catalogs/${catalog}/{entryId}`,
    right: "delete",
    summary: `Delete a ${one}`,
    description: `${MANAGES_LIST} One that nothing has or names is gone for good. With replaceWith its tasks get that one before, which is in their history, but no webhook, rule or notification is set off, and saved views that name the deleted one name the other. What a task still has, or what a rule or an import that is not done still names, is only deactivated: it stays readable there and cannot be chosen anymore. That can also be in a project you do not see. The history of a task goes on naming a deleted ${one} by its id. Needs the version in If-Match.${
      catalog === "statuses"
        ? " 409 conflict: the last active status of the category open in a list and the status the checkbox sets cannot be deleted."
        : ""
    }`,
    params: catalogEntryParamsSchema,
    query: entryDeletionQueries[catalog],
    responses: { 200: deletedEntrySchema },
    ...(catalog === "statuses" && { errors: [409] }),
    versioned: true,
  };
});

export const katalogeEndpoints: Endpoint[] = [
  ...entryEndpoints,
  ...deletionEndpoints,
  ...listEndpoints,
  ...projectEndpoints,
];
