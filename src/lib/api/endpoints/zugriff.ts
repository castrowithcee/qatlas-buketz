import { z } from "zod";
import {
  GROUP_DESCRIPTION_MAX_LENGTH,
  GROUP_NAME_MAX_LENGTH,
} from "@/lib/groups/rules";
import { COLORS } from "@/lib/catalogs/rules";
import {
  PROJECT_DESCRIPTION_MAX_LENGTH,
  PROJECT_LINK_LABEL_MAX_LENGTH,
  PROJECT_LINK_URL_MAX_LENGTH,
  PROJECT_LINKS_MAX,
} from "@/lib/projects/details";
import {
  PROJECT_CODE_MAX_LENGTH,
  PROJECT_CODE_MIN_LENGTH,
} from "@/lib/projects/code";
import { PROJECT_HISTORY_ACCESS } from "@/lib/projects/history-access";
import {
  PROJECT_ARCHIVE_FILTERS,
  PROJECT_GROUPS,
  PROJECT_SORTS,
  TARGET_DATE_PERIODS,
  type ProjectGrouping,
  type ProjectOrder,
} from "@/lib/projects/overview-rules";
import { PROJECT_SHARING } from "@/lib/projects/sharing";
import {
  CHAT_LEVELS,
  TOKEN_AREAS,
  TOKEN_LEVELS,
  TOKEN_RIGHTS,
  type TokenArea,
  type TokenLevel,
  type TokenRight,
} from "@/lib/tokens/levels";
import { versionField, type Endpoint } from "../contract";
import { customFieldsChangeSchema, customFieldsSchema } from "../custom-fields";
import {
  anyOf,
  customFieldsParam,
  dateParam,
  fieldName,
  fieldOr,
  orderParam,
  orNone,
} from "../params";
import { listQuery } from "../query";
import { peopleSearch } from "./people-search";

export const accountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
});

const reachableName = z.string().nullable().meta({
  description: "Null when the account no longer reaches it.",
});

const scopedPlaces = z.array(
  z.object({
    id: z.uuid(),
    name: reachableName,
    workspaceId: z.uuid().nullable(),
    workspaceName: reachableName,
  }),
);

export const meSchema = accountSchema.extend({
  token: z
    .object({
      id: z.uuid(),
      name: z.string(),
      readOnly: z.boolean().meta({
        description:
          "Whether the token changes nothing outside the chat. With all levels 'manage' it is a token from before the levels: it reads whatever its account reads, more than the level 'read' shows, such as the audit log.",
      }),
      levels: z
        .object(
          Object.fromEntries(
            TOKEN_AREAS.map((area) => [area, z.enum(TOKEN_LEVELS)]),
          ) as Record<TokenArea, z.ZodEnum<{ [K in TokenLevel]: K }>>,
        )
        .meta({
          description:
            "By area: projects with their pages, files and boards, knowledge (teamspaces and personal areas), bases with their apps. A level never adds to what the account may do. With 'none' everything in the area behaves as if it did not exist. Creating a place needs 'manage' in its area, what concerns the whole workspace needs it in all.",
        }),
      chat: z.enum(CHAT_LEVELS).meta({
        description:
          "What the token may do in the chat of the workspaces it reaches, whatever its other levels are. none: every call of the chat answers 403. read: it reads channels, messages, reactions and the conversations of its agent, never direct ones between people. write: it writes and reacts as well, as its agent.",
      }),
      rights: z
        .object(
          Object.fromEntries(
            TOKEN_RIGHTS.map((right) => [right, z.boolean()]),
          ) as Record<TokenRight, z.ZodBoolean>,
        )
        .meta({
          description:
            "Whether the token may delete, export and import, and with automate manage webhooks and change rules, each only as far as its levels and the account go.",
        }),
      scope: z
        .object({
          workspaces: z
            .array(z.object({ id: z.uuid(), name: reachableName }))
            .meta({
              description:
                "Reachable with everything in them that the account sees, personal areas with their projects and bases included unless excludesPersonal is true.",
            }),
          projects: scopedPlaces.meta({
            description:
              "Single projects; their workspace is reachable only with these, the teamspaces and the bases. What the account no longer reaches is listed here, even if it was another kind of place.",
          }),
          teamspaces: scopedPlaces.meta({
            description:
              "Single teamspaces; their workspace is reachable only with these, the projects and the bases.",
          }),
          bases: scopedPlaces.meta({
            description:
              "Single bases; their workspace is reachable only with these, the projects and the teamspaces.",
          }),
          personal: scopedPlaces.meta({
            description:
              "Single personal areas, each with its pages, files and boards alone; projects and bases in one are named under these. Their workspace is reachable only with these and the other single places.",
          }),
        })
        .nullable()
        .meta({
          description:
            "Workspaces, projects, teamspaces, bases and personal areas the token is restricted to, null without such a restriction.",
        }),
      excludesPersonal: z.boolean().meta({
        description:
          "Whether the token leaves out every personal area and the projects and bases in it.",
      }),
      expiresAt: z.iso.datetime().nullable().meta({
        description:
          "From then on the token answers 401 token_expired, until its account gives it a later date. null for a token without an end.",
      }),
    })
    .nullable()
    .meta({ description: "The calling token, null for a session." }),
  agent: z
    .object({
      id: z.uuid(),
      name: z.string().meta({
        description:
          "What the agent did is shown under this name, as tokenName elsewhere.",
      }),
      description: z.string().meta({
        description:
          "What it is for, in the words of the account. May be empty.",
      }),
      workspace: z.literal(true).optional().meta({
        description:
          "An agent of the workspace, which belongs to no person. email of the account is empty then.",
      }),
    })
    .nullable()
    .meta({
      description:
        "The agent that the calling token belongs to, null for a session. It stays the same when its token is replaced.",
    }),
});

export const WORKSPACE_FIELDS = [
  "id",
  "name",
  "canManageMembers",
  "version",
] as const;
export const WORKSPACE_CORE_FIELDS = ["id", "name"] as const;

export const workspaceSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    canManageMembers: z
      .boolean()
      .meta({ description: "Whether the account may manage the members." }),
    version: z.int().meta({ description: "Needed to rename the workspace." }),
  })
  .partial();

export const workspaceChangeSchema = z.strictObject({
  name: z.string(),
  version: versionField,
});

const calendarShown = z.boolean().meta({
  description:
    "Whether calendar subscriptions show the titles and projects of the tasks of the workspace. Otherwise each entry only says that a task is due, with its link.",
});
export const calendarTitlesSchema = z.object({
  shown: calendarShown,
  version: z
    .int()
    .meta({ description: "Of all settings of the workspace together." }),
});
export const calendarTitlesChangeSchema = z.strictObject({
  shown: calendarShown,
  version: versionField,
});

export const renamedWorkspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z.int(),
});

export const workspaceCursorSchema = z.object({
  name: z.string(),
  id: z.uuid(),
});

export const workspaceListQuerySchema = listQuery(
  WORKSPACE_FIELDS,
  WORKSPACE_CORE_FIELDS,
);

export const workspaceListSchema = z.object({
  data: z.array(workspaceSchema),
  nextCursor: z.string().nullable().meta({
    description: "Cursor of the next page, null on the last page.",
  }),
});

const sharingField = z.enum(PROJECT_SHARING);
const SHARING =
  "Who adds tasks of the project to other projects, other tasks to it, and takes them out: editors for everybody who may edit, managers only for those who manage it.";

const historyAccessField = z.enum(PROJECT_HISTORY_ACCESS);
const HISTORY_ACCESS =
  "Who sees the history and the earlier versions of tasks and pages of the project: editors for everybody whose role includes it, from editor on, managers only for those who manage it.";

/** Shared by the kinds of places. */
export const responsibleGroupSchema = z
  .object({ id: z.uuid(), name: z.string() })
  .nullable()
  .meta({
    description:
      "The group responsible for it, one of those with a role there: whoever leads the group manages it. null without one. It ends with the role of the group.",
  });
export const responsibleGroupIdField = z.uuid().nullable().meta({
  description:
    "The group responsible for it from now on, one of those with a role there, null for none. Needs a session, a token answers 403 token_not_allowed.",
});
export const responsibleGroupFilter = {
  responsibleGroupId: z.uuid().optional().meta({
    description:
      "Only those this group is responsible for. Among those the account sees, so a group that it does not see or that does not exist finds none.",
  }),
};

export const PROJECT_FIELDS = [
  "id",
  "name",
  "code",
  "hidesShortIds",
  "personalAreaId",
  "archived",
  "version",
  "customFields",
  "sharing",
  "historyAccess",
  "responsibleGroup",
  "role",
  "statusId",
  "lead",
  "startDate",
  "targetDate",
  "color",
  "description",
  "webLinks",
  "progress",
  "instructionsVersion",
] as const;
export const PROJECT_CORE_FIELDS = ["id", "name"] as const;

const CODE =
  "Starts the short ids of the tasks of the project, like WEB in WEB-12.";
const HIDES_SHORT_IDS =
  "Whether the app leaves out the short ids of the tasks of the project. They go on working, and this API always tells them.";
const calendarDate = z.string().nullable();
const projectColor = z.enum(COLORS).nullable().meta({
  description: "A named color, its look depends on the theme.",
});
const projectLinks = z.array(
  z.strictObject({
    label: z.string().meta({
      description: `1 to ${PROJECT_LINK_LABEL_MAX_LENGTH} characters after trimming.`,
    }),
    url: z.string().meta({
      description: `An http or https address, at most ${PROJECT_LINK_URL_MAX_LENGTH} characters.`,
    }),
  }),
);

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  code: z.string().meta({ description: CODE }),
  hidesShortIds: z.boolean().meta({ description: HIDES_SHORT_IDS }),
  personalAreaId: z.uuid().nullable().meta({
    description:
      "The personal area the project lies in, until its owner hands it over to the team: only its owner and accounts invited into the project see it, no owner of the workspace. null for a project of the team.",
  }),
  archived: z.boolean(),
  version: z.int().meta({ description: "Needed to change the project." }),
  customFields: customFieldsSchema,
  sharing: sharingField.nullable().meta({
    description: `${SHARING} null unless the account may manage the project.`,
  }),
  historyAccess: historyAccessField.nullable().meta({
    description: `${HISTORY_ACCESS} null unless the account may manage the project.`,
  }),
  responsibleGroup: responsibleGroupSchema,
  role: z.string().nullable().meta({
    description:
      "Name of the strongest project role the account holds, own, through a group or as its lead, for display. Null for an owner of the workspace who holds none.",
  }),
  statusId: z.uuid().nullable().meta({
    description: "Entry of the catalog project-statuses of the workspace.",
  }),
  lead: z.object({ id: z.uuid(), name: z.string() }).nullable().meta({
    description:
      "The member who leads the project. It gives no rights and empties when the membership ends.",
  }),
  startDate: calendarDate.meta({ description: "YYYY-MM-DD." }),
  targetDate: calendarDate.meta({ description: "YYYY-MM-DD." }),
  color: projectColor,
  description: z.string().meta({ description: "Markdown, empty without one." }),
  webLinks: projectLinks,
  progress: z.object({ done: z.int(), total: z.int() }).meta({
    description:
      "Tasks of the project that the account sees, without discarded and deleted ones.",
  }),
  instructionsVersion: z.int().nullable().meta({
    description:
      "The version of the instructions that agents get for work in the project, null without any. GET /api/v1/me/instructions?project=<id> has them. A change of them does not change the version of the project.",
  }),
});

const meOrNone = z.union([z.literal("me"), orNone]);

/** The filters of the list and of the counts. */
const projectFilterShape = {
  status: anyOf(
    orNone,
    "Only projects with this project status, none for those without one.",
  ),
  lead: anyOf(
    meOrNone,
    "Only projects led by this account: me for the own one, none for those without a lead.",
  ),
  member: anyOf(
    z.union([z.literal("me"), z.uuid()]),
    "Only projects this account is a member of, itself or through a group: me for the own one.",
  ),
  responsibleGroupId: anyOf(
    orNone,
    "Only projects this group is responsible for, none for those without a responsible group. Among those the account sees, so a group that it does not see or that does not exist finds none.",
  ),
  targetDate: dateParam(
    TARGET_DATE_PERIODS,
    "Expected overdue, none or a date YYYY-MM-DD.",
  ).meta({
    description:
      "overdue: the target date is before today in UTC. none: projects without a target date. YYYY-MM-DD: target date up to and including this day.",
  }),
  personalAreaId: anyOf(
    orNone,
    "Only projects in this personal area, none for those of the team. Default all.",
  ),
  archive: z.enum(PROJECT_ARCHIVE_FILTERS).optional().meta({
    description:
      "Only projects that are not archived (active), only archived ones, or all. Default all.",
  }),
  editable: z.literal("true").optional().meta({
    description:
      "Only projects in which the account may add and change tasks. Default all.",
  }),
  customFields: customFieldsParam("projects"),
};
const projectSort = z.union([z.enum(PROJECT_SORTS), fieldName]);

/** What a checked sort parameter names. */
export const projectOrder = (sort: string) => fieldOr<ProjectOrder>(sort);
/** What a checked groupBy parameter names. */
export const projectGrouping = (groupBy: string) =>
  fieldOr<ProjectGrouping>(groupBy);

/** A cursor belongs to the order it was made in. */
export function projectCursorSchema(sort: string, order: string) {
  return z.object({
    sort: z.literal(sort),
    order: z.literal(order),
    key: z.string().nullable(),
    id: z.uuid(),
  });
}

const PROJECT_LIST_FIELDS = [...PROJECT_FIELDS, "members"];

export const projectListQuerySchema = listQuery(
  PROJECT_LIST_FIELDS,
  PROJECT_CORE_FIELDS,
).extend({
  ...projectFilterShape,
  sort: projectSort.default("name").meta({
    description:
      "Default name. status is the order of the catalog, lead the name of the lead, progress the share of done tasks, without any for a project without tasks. customFields.<fieldId> sorts by a custom field of the projects: options by their order, accounts by name, texts by their first 100 characters. Missing values come last in both directions.",
  }),
  order: orderParam,
});

export const projectCountQuerySchema = z.strictObject({
  ...projectFilterShape,
  groupBy: z.union([z.enum(PROJECT_GROUPS), fieldName]).meta({
    description:
      "What to count by. customFields.<fieldId> takes a single_select, person or checkbox field of the projects.",
  }),
});

export const projectCountSchema = z.object({
  data: z.array(
    z.object({
      value: z.union([z.string(), z.boolean()]).nullable().meta({
        description:
          "Id or checkbox state; null for the projects without a value.",
      }),
      count: z.int(),
    }),
  ),
});

export const projectListSchema = z.object({
  data: z.array(
    projectSchema
      .extend({
        members: z
          .array(z.object({ id: z.uuid(), name: z.string() }))
          .meta({ description: "The members, own or through a group." }),
      })
      .partial(),
  ),
  nextCursor: z.string().nullable().meta({
    description: "Cursor of the next page, null on the last page.",
  }),
});

export const projectCreationSchema = z
  .strictObject({
    name: z.string().meta({
      description: "1 to 100 characters after trimming.",
    }),
    personal: z.literal(true).optional().meta({
      description:
        "Creates it in the personal area of the calling account, without it for the team. Not together with responsibleGroup, groups have no role there.",
    }),
    responsibleGroup: z
      .strictObject({
        id: z.uuid().meta({
          description: "A group of the workspace that the account belongs to.",
        }),
        roleId: z.uuid().meta({
          description: "The role all members of the group get in the project.",
        }),
      })
      .optional()
      .meta({
        description:
          "The group responsible for the project, whose leads manage it. Needs a session, a token answers 403 token_not_allowed.",
      }),
    statusListId: z.uuid().optional().meta({
      description:
        "The list of the workspace with the statuses of its tasks, without it the default one.",
    }),
    typeListId: z.uuid().optional().meta({
      description: "The same for the types of its tasks.",
    }),
  })
  .refine(
    ({ personal, responsibleGroup }) => !personal || !responsibleGroup,
    "Send either 'personal' or 'responsibleGroup'.",
  );

export const workspaceParamsSchema = z.object({ workspaceId: z.uuid() });
export const projectParamsSchema = z.object({ projectId: z.uuid() });
export const baseParamsSchema = z.object({ baseId: z.uuid() });

export const projectChangeSchema = z
  .strictObject({
    version: versionField,
    name: z.string().optional().meta({
      description: "New name, 1 to 100 characters after trimming.",
    }),
    code: z
      .string()
      .optional()
      .meta({
        description: `${CODE} ${PROJECT_CODE_MIN_LENGTH} to ${PROJECT_CODE_MAX_LENGTH} letters from A to Z or digits, small letters become capitals. Unique among the projects of the team of a workspace, and among those of a personal area. The former one stays with the project and goes on leading to its tasks. 409 for one that another project has or had, also one that the account does not see.`,
      }),
    hidesShortIds: z
      .boolean()
      .optional()
      .meta({ description: HIDES_SHORT_IDS }),
    archived: z
      .literal(true)
      .optional()
      .meta({ description: "true archives the project." }),
    sharing: sharingField.optional().meta({ description: SHARING }),
    historyAccess: historyAccessField
      .optional()
      .meta({ description: HISTORY_ACCESS }),
    responsibleGroupId: responsibleGroupIdField.optional(),
    customFields: customFieldsChangeSchema,
    statusId: z.uuid().nullable().optional().meta({
      description:
        "An active project status of the workspace, null for none. A status that was deactivated since stays.",
    }),
    leadId: z.uuid().nullable().optional().meta({
      description: "Account of a member of the project, null for none.",
    }),
    startDate: calendarDate
      .optional()
      .meta({ description: "YYYY-MM-DD, null for none." }),
    targetDate: calendarDate.optional().meta({
      description: "YYYY-MM-DD, not before the start date, null for none.",
    }),
    color: projectColor.optional(),
    description: z
      .string()
      .optional()
      .meta({
        description: `Markdown, at most ${PROJECT_DESCRIPTION_MAX_LENGTH} characters.`,
      }),
    webLinks: projectLinks.optional().meta({
      description: `All links, replaces the previous ones, at most ${PROJECT_LINKS_MAX}.`,
    }),
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) => key !== "version" && value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  );

const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});
const BY_A_GROUP_MANAGER =
  "Needs the permission to manage the groups of the workspace, two-factor authentication and a session, a token answers 403 token_not_allowed.";

export const groupSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z
    .string()
    .meta({ description: "Plain text, empty without one." }),
  memberCount: z.int(),
  version: z.int().meta({
    description:
      "Needed to change or delete the group. Members and roles do not count for it.",
  }),
});
const GROUP_FIELDS = Object.keys(groupSchema.shape);
export const GROUP_CORE_FIELDS = ["id", "name"] as const;
export const groupListQuerySchema = listQuery(GROUP_FIELDS, GROUP_CORE_FIELDS);
/** The cursor of the groups, of their members and of the groups in a place. */
export const groupCursorSchema = z.object({ name: z.string(), id: z.uuid() });

const groupName = z.string().meta({
  description: `1 to ${GROUP_NAME_MAX_LENGTH} characters after trimming, in one line.`,
});
const groupDescription = z.string().meta({
  description: `Plain text, at most ${GROUP_DESCRIPTION_MAX_LENGTH} characters after trimming.`,
});
export const groupCreationSchema = z.strictObject({
  name: groupName,
  description: groupDescription.default(""),
});
export const groupChangeSchema = z
  .strictObject({
    version: versionField,
    name: groupName.optional(),
    description: groupDescription.optional(),
  })
  .refine(
    ({ name, description }) => name !== undefined || description !== undefined,
    "Send 'name' or 'description'.",
  );
export const groupParamsSchema = workspaceParamsSchema.extend({
  groupId: z.uuid(),
});

export const groupMemberSchema = z.object({
  id: z.uuid().meta({ description: "Id of the account." }),
  name: z.string(),
  email: z.string().nullable().meta({
    description:
      "null unless a signed-in person who manages the groups asks, always null for a token.",
  }),
  external: z
    .boolean()
    .meta({ description: "Whether the account is a guest of the workspace." }),
  lead: z.boolean().meta({
    description:
      "Whether the account leads the group and so manages every place the group is responsible for.",
  }),
});
const GROUP_MEMBER_FIELDS = Object.keys(groupMemberSchema.shape);
export const GROUP_MEMBER_CORE_FIELDS = ["id", "name"] as const;
export const groupMemberListQuerySchema = listQuery(
  GROUP_MEMBER_FIELDS,
  GROUP_MEMBER_CORE_FIELDS,
).extend({
  q: peopleSearch(" or, where it is shown, in their address of e-mail"),
});
export const groupMemberCreationSchema = z.strictObject({
  accountId: z.uuid().meta({ description: "A member of the workspace." }),
});
export const groupMemberChangeSchema = z.strictObject({
  lead: z
    .boolean()
    .meta({ description: "true makes the member a lead, false ends it." }),
});
export const groupMemberParamsSchema = groupParamsSchema.extend({
  accountId: z.uuid(),
});

export const placeGroupSchema = z.object({
  id: z.uuid().meta({ description: "Id of the group." }),
  name: z.string(),
  memberCount: z.int(),
  roleId: z.uuid(),
  role: z.string().meta({ description: "Name of the role, for display." }),
  responsible: z.boolean().meta({
    description:
      "Whether the group is the one responsible for the place. Set with responsibleGroupId of the project, teamspace or base.",
  }),
  version: z.int().meta({
    description:
      "Of the role in this place, needed to change or remove it. Not the one of the group.",
  }),
});
const PLACE_GROUP_FIELDS = Object.keys(placeGroupSchema.shape);
export const PLACE_GROUP_CORE_FIELDS = ["id", "name", "role"] as const;
export const placeGroupListQuerySchema = listQuery(
  PLACE_GROUP_FIELDS,
  PLACE_GROUP_CORE_FIELDS,
);
const placeRoleId = z
  .uuid()
  .meta({ description: "One of the roles in the list of the groups." });
export const placeGroupCreationSchema = z.strictObject({
  groupId: z.uuid().meta({ description: "A group of the workspace." }),
  roleId: placeRoleId,
});
export const placeGroupChangeSchema = z.strictObject({
  version: versionField,
  roleId: placeRoleId,
});

/** The endpoints for the roles of groups in one kind of place. */
export function placeGroupEndpoints(
  path: string,
  params: z.ZodObject,
  place: "project" | "teamspace" | "base",
): Endpoint[] {
  const manage = `Needs the permission to manage the ${place} and a session, a token answers 403 token_not_allowed.`;
  const groupPath = `${path}/{groupId}`;
  const groupParams = params.extend({ groupId: z.uuid() });
  return [
    {
      method: "GET",
      path,
      summary: `The groups with a role in a ${place}`,
      description: `For everybody who may see the ${place}, sorted by name, paged with limit and cursor. Every page also carries the roles the account can give there.`,
      params,
      query: placeGroupListQuerySchema,
      responses: {
        200: z.object({
          data: z.array(placeGroupSchema.partial()),
          nextCursor,
          roles: z.array(z.object({ id: z.uuid(), name: z.string() })).meta({
            description: "The one with the fewest permissions first.",
          }),
        }),
      },
    },
    {
      method: "POST",
      path,
      summary: `Give a group a role in a ${place}`,
      description: `${manage} All members of the group have the role from then on. Nobody gives a role with rights they do not hold there, otherwise 403. A group that has a role there already answers 409.`,
      params,
      body: placeGroupCreationSchema,
      responses: { 201: placeGroupSchema },
      errors: [409],
    },
    {
      method: "PATCH",
      path: groupPath,
      summary: `Change the role of a group in a ${place}`,
      description: `${manage} Nobody gives a role with rights they do not hold there, otherwise 403. Somebody who may manage the ${place} has to remain, otherwise 409.`,
      params: groupParams,
      body: placeGroupChangeSchema,
      responses: { 200: placeGroupSchema },
      versioned: true,
    },
    {
      method: "DELETE",
      path: groupPath,
      summary: `Take the role in a ${place} from a group`,
      description: `${manage} Its members lose what they had through it alone. Somebody who may manage the ${place} has to remain, otherwise 409.`,
      params: groupParams,
      responses: { 204: null },
      versioned: true,
    },
  ];
}

const GROUPS = "/api/v1/workspaces/{workspaceId}/groups";
const GROUP = `${GROUPS}/{groupId}`;
const GROUP_MEMBERS = `${GROUP}/members`;

const groupEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: GROUPS,
    summary: "The groups of a workspace",
    description:
      "Accounts that hold a role in a place together. Only those the account may see, sorted by name, paged with limit and cursor. Without fields only id and name are returned.",
    params: workspaceParamsSchema,
    query: groupListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(groupSchema.partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "POST",
    path: GROUPS,
    summary: "Create a group",
    description: `${BY_A_GROUP_MANAGER} The group starts without members and roles.`,
    params: workspaceParamsSchema,
    body: groupCreationSchema,
    responses: { 201: groupSchema },
  },
  {
    method: "GET",
    path: GROUP,
    summary: "One group",
    description: "For everybody who may see it.",
    params: groupParamsSchema,
    responses: { 200: groupSchema },
  },
  {
    method: "PATCH",
    path: GROUP,
    summary: "Change a group",
    description: `${BY_A_GROUP_MANAGER} Renames or describes. Returns it with its new version.`,
    params: groupParamsSchema,
    body: groupChangeSchema,
    responses: { 200: groupSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: GROUP,
    right: "delete",
    summary: "Delete a group",
    description: `${BY_A_GROUP_MANAGER} Its members lose what they had through it alone. Refused with 409 if nobody else would manage one of its places.`,
    params: groupParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "GET",
    path: GROUP_MEMBERS,
    summary: "The members of a group",
    description:
      "For everybody who may see the group, sorted by name, paged with limit and cursor. Without fields only id and name are returned.",
    params: groupParamsSchema,
    query: groupMemberListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(groupMemberSchema.partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "POST",
    path: GROUP_MEMBERS,
    summary: "Add a member to a group",
    description: `${BY_A_GROUP_MANAGER} The account takes the rights of every role of the group, so the caller needs them too, and gets every app the group has access to and every page that is shared with it or names it as an editor, so the caller manages their bases and the places of these pages, otherwise 403 group_not_assignable.`,
    params: groupParamsSchema,
    body: groupMemberCreationSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "PATCH",
    path: `${GROUP_MEMBERS}/{accountId}`,
    summary: "Make a member lead of a group, or no longer",
    description: `${BY_A_GROUP_MANAGER} A group can have several leads. They manage every place the group is responsible for, so making somebody lead takes the rights of a manager there, otherwise 403 group_not_assignable. Refused with 409 if nobody else would manage one of these places.`,
    params: groupMemberParamsSchema,
    body: groupMemberChangeSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "DELETE",
    path: `${GROUP_MEMBERS}/{accountId}`,
    summary: "Remove a member from a group",
    description: `${BY_A_GROUP_MANAGER} The account loses what it had through the group alone. Refused with 409 if nobody else would manage one of its places.`,
    params: groupMemberParamsSchema,
    responses: { 204: null },
    errors: [409],
  },
];

const bytes = z.int().min(0);
const calculated = z.iso.datetime();
const fewPeople = "null when fewer than three people are behind it, or none";
const inFives = (description: string) =>
  z
    .int()
    .nullable()
    .meta({
      description: `${description} In steps of five, at least 5, ${fewPeople}.`,
    });
const workspaceUsageSchema = z.object({
  usage: z
    .object({
      calculatedAt: calculated.meta({
        description: "Of counts and storage, which are renewed every hour.",
      }),
      counts: z
        .object({
          members: z.int(),
          guests: z.int(),
          projects: z.int(),
          archivedProjects: z.int(),
          pages: z.int().meta({ description: "Pages in teamspaces." }),
        })
        .meta({
          description:
            "What belongs to the team, without the trash. Personal areas and what is in them are not counted.",
        }),
      storage: z.object({
        totalBytes: bytes.meta({
          description: "The sum of all parts that are shown here.",
        }),
        places: z
          .array(
            z.object({
              id: z.uuid(),
              kind: z.enum(["project", "teamspace", "base"]),
              name: z.string(),
              bytes,
            }),
          )
          .meta({
            description:
              "The places the account sees and that hold something, the largest first. Every version of a file counts.",
          }),
        hiddenPlacesBytes: bytes.meta({
          description:
            "All other places of the team together. 0 when there are none, or none that holds something.",
        }),
        trashBytes: bytes.meta({
          description: "Deleted files and deleted places of the team.",
        }),
        otherBytes: bytes.meta({
          description: "Of the team, but of no place and not of the chat.",
        }),
        chatBytes: bytes.meta({
          description:
            "The files of the chat together, also those of private channels. Nothing tells of which.",
        }),
        personalBytes: bytes.nullable().meta({
          description: `All personal areas together, with their trash. In steps of 100 MB (104857600 bytes), renewed every week, ${fewPeople}. Then totalBytes does not contain it.`,
        }),
        limitBytes: bytes.nullable().meta({
          description:
            "The most that the workspace may store, trash and personal areas included, as it is now. At the limit uploads and copies answer 507 storage_limit_reached. null without a limit. Only an instance admin sets it, in the app.",
        }),
      }),
      activity: z
        .object({
          calculatedAt: calculated.meta({
            description: "Renewed every week.",
          }),
          from: z.iso.date().meta({ description: "First day in UTC." }),
          to: z.iso.date().meta({ description: "Last day in UTC." }),
          activeMembers: inFives(
            "Who changed or commented tasks, pages or entries of bases, themselves or through an agent. Below three all of activity except agents is null.",
          ),
          completedTasks: inFives(
            "Tasks that were completed and still are done.",
          ),
          editedPages: inFives("Pages that were created or changed."),
          agentShare: z.int().min(0).max(100).nullable().meta({
            description:
              "Percent of the changes that agents made, in steps of ten. null unless three people stand behind those of agents and three behind the others.",
          }),
          agents: inFives(
            "Agents with a valid access at the time of the calculation.",
          ),
        })
        .meta({
          description:
            "The 30 days before the calculation, in places of the team only.",
        }),
    })
    .nullable()
    .meta({
      description:
        "null until a new workspace is calculated for the first time.",
    }),
  externalAccess: z
    .object({
      externalAccounts: z.int().min(0).meta({
        description: "Members with the predefined role guest.",
      }),
      publicLinks: z.int().min(0).meta({
        description:
          "Published pages and teamspaces, public apps and unexpired guest links of boards, in places the account sees. Links that rest because the workspace allows none are not counted.",
      }),
      openInvitations: z.int().min(0).nullable().meta({
        description:
          "Neither accepted nor expired. null without the permission to manage members.",
      }),
    })
    .meta({
      description:
        "Access from outside, exact and as of this request, unlike the rest.",
    }),
});

export const zugriffEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/me",
    summary: "The calling account",
    description:
      "The account the token or session belongs to, and the restriction of the calling token.",
    responses: { 200: meSchema },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces",
    summary: "The workspaces of the calling account",
    description:
      "Only workspaces the account is a member of, also for an instance admin. Sorted by name, paged with limit and cursor. Without fields only id and name are returned.",
    query: workspaceListQuerySchema,
    responses: { 200: workspaceListSchema },
  },
  {
    method: "PATCH",
    path: "/api/v1/workspaces/{workspaceId}",
    summary: "Rename a workspace",
    description:
      "Needs to be an owner of the workspace, two-factor authentication and a session, a token answers 403 token_not_allowed. Returns the workspace with its new version, which GET /api/v1/workspaces lists with fields=version.",
    params: workspaceParamsSchema,
    body: workspaceChangeSchema,
    responses: { 200: renamedWorkspaceSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/calendar-titles",
    summary: "Whether calendar subscriptions of a workspace show titles",
    description:
      "Needs the permission to change the settings of the workspace, two-factor authentication and a session, a token answers 403 token_not_allowed.",
    params: workspaceParamsSchema,
    responses: { 200: calendarTitlesSchema },
  },
  {
    method: "PATCH",
    path: "/api/v1/workspaces/{workspaceId}/calendar-titles",
    summary: "Change whether calendar subscriptions show titles",
    description:
      "Needs the permission to change the settings of the workspace, two-factor authentication and a session, a token answers 403 token_not_allowed. It counts from the next time a calendar fetches its subscription. The change is in the audit log.",
    params: workspaceParamsSchema,
    body: calendarTitlesChangeSchema,
    responses: { 200: calendarTitlesSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/usage",
    summary: "What a workspace holds, stores and is used for",
    description:
      "Needs the permission to see usage and storage and an account with two-factor authentication. usage is calculated ahead, calculatedAt tells when, and nothing in it tells of a single person. externalAccess is as of this request.",
    params: workspaceParamsSchema,
    responses: { 200: workspaceUsageSchema },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/projects",
    summary: "The projects of a workspace that the calling account sees",
    description:
      "Only projects the account is a member of, itself or through a group, also for a workspace admin, and all of them for an owner of the workspace, except those in personal areas of others. The projects in the personal area of the account and those it is invited to are among them, personalAreaId tells them apart. Archived ones included unless archive says otherwise. Several filters all have to match. Sorted by name unless sort says otherwise, paged with limit and cursor. A cursor belongs to its sort and order. Without fields only id and name are returned.",
    params: workspaceParamsSchema,
    query: projectListQuerySchema,
    responses: { 200: projectListSchema },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/{workspaceId}/projects",
    summary: "Create a project",
    description:
      "Needs the permission to create projects in the workspace, which a token restricted to single places never has. The account becomes its manager, and with responsibleGroup that group gets its role. With personal it lies in the personal area of the account and needs the permission to have one instead: Nobody else sees it without an invitation into the project, owners of the workspace neither. The area is created with it when there is none yet. 403 for an account that may not have one, such as a guest, and for a token that leaves personal areas out or is restricted to single places.",
    params: workspaceParamsSchema,
    body: projectCreationSchema,
    responses: { 201: projectSchema },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/project-counts",
    summary: "How many projects fall into each group",
    description:
      "Counts the projects of the list with the same filters, by status, lead, responsible group or a custom field. Empty groups are left out.",
    params: workspaceParamsSchema,
    query: projectCountQuerySchema,
    responses: { 200: projectCountSchema },
  },
  {
    method: "PATCH",
    path: "/api/v1/projects/{projectId}",
    summary: "Change a project",
    description:
      "Renames, archives, sets who shares its tasks, who sees its history, the responsible group, status, lead, period, color, description, web links and the values of the custom fields added to the project with target project. customFields alone need the permission to edit the project, everything else, also together with customFields, the permission to manage it. Without the former responsible group somebody who may manage the project has to remain, otherwise 409. Returns the changed project with its new version.",
    params: projectParamsSchema,
    body: projectChangeSchema,
    responses: { 200: projectSchema },
    versioned: true,
  },
  ...groupEndpoints,
  ...placeGroupEndpoints(
    "/api/v1/projects/{projectId}/groups",
    projectParamsSchema,
    "project",
  ),
];
