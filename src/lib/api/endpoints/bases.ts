import {
  BASE_NOT_PROTECTED,
  baseProtectionEndpoints,
  baseProtectionField,
} from "./base-protection";
import { z } from "zod";
import {
  BASE_DESCRIPTION_MAX_LENGTH,
  BASE_NAME_MAX_LENGTH,
} from "@/lib/bases/rules";
import { versionField, type Endpoint } from "../contract";
import { orNone } from "../params";
import { listQuery } from "../query";
import { appAccessEndpoints } from "./app-access";
import { appEntryEndpoints } from "./app-entries";
import { appFormEndpoints } from "./app-forms";
import { appsEndpoints } from "./apps";
import { baseAutomationEndpoints } from "./base-automations";
import { baseButtonEndpoints } from "./base-buttons";
import { baseCommentEndpoints } from "./base-comments";
import { baseEntryQueryEndpoints } from "./base-entry-query";
import { baseEntryEndpoints } from "./base-entries";
import { baseEntryFileEndpoints } from "./base-entry-files";
import { baseExportEndpoints } from "./base-export";
import { baseFieldEndpoints } from "./base-fields";
import { baseHistoryEndpoints } from "./base-history";
import { baseImportEndpoints } from "./base-imports";
import { baseLayoutEndpoints } from "./base-layout";
import { baseTrashEndpoints } from "./base-trash";
import { basePageFormEndpoints } from "./base-page-forms";
import { baseViewEndpoints } from "./base-views";
import { baseWebhookEndpoints } from "./base-webhooks";
import {
  teamspaceMemberChangeSchema,
  teamspaceMemberCreationSchema,
  teamspaceMemberSchema,
} from "./projektwissen";
import {
  baseParamsSchema,
  placeGroupEndpoints,
  responsibleGroupIdField,
  responsibleGroupSchema,
  workspaceParamsSchema,
} from "./zugriff";
import { placeMemberSearch } from "./people-search";

export { baseParamsSchema };

const baseName = z.string().meta({
  description: `1 to ${BASE_NAME_MAX_LENGTH} characters after trimming, in one line.`,
});
const baseDescription = z.string().meta({
  description: `Plain text, at most ${BASE_DESCRIPTION_MAX_LENGTH} characters after trimming.`,
});
const description = z
  .string()
  .meta({ description: "Plain text, empty without one." });
const entryCount = z.int().meta({ description: "Number of its entries." });

export const baseSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  personalAreaId: z.uuid().nullable().meta({
    description:
      "The personal area the base lies in: only its owner and accounts invited into the base see it, no owner of the workspace. null for a base of the team.",
  }),
  description,
  archived: z.boolean(),
  protection: baseProtectionField,
  responsibleGroup: responsibleGroupSchema,
  timeZone: z.string().meta({
    description:
      "What times in the formulas of the base read as, and where the days of times in filters, groups and charts begin, for everybody. Name of the IANA time zone database.",
  }),
  version: z.int().meta({
    description: "Needed to change the base. Its tables do not count for it.",
  }),
  role: z.string().nullable().meta({
    description:
      "Name of the role the account holds in the base, for display. null when it sees it without being a member.",
  }),
  tables: z
    .array(z.object({ id: z.uuid(), name: z.string(), entryCount }))
    .meta({ description: "In their order." }),
});
export const BASE_CORE_FIELDS = ["id", "name"] as const;

export const baseListQuerySchema = listQuery(
  Object.keys(baseSchema.shape),
  BASE_CORE_FIELDS,
).extend({
  groupId: z.uuid().optional().meta({
    description:
      "Only those where this group has a role. Among those the account sees, so a group that it does not see or that does not exist finds none.",
  }),
  personalAreaId: orNone.optional().meta({
    description:
      "Only bases in this personal area, none for those of the team. Default all.",
  }),
  archived: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional()
    .meta({
      description:
        "true lists the archived bases, and only them. Without it only those in use are listed.",
    }),
});

export const baseCreationSchema = z
  .strictObject({
    name: baseName,
    description: baseDescription.default(""),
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
          description: "The role all members of the group get in the base.",
        }),
      })
      .optional()
      .meta({
        description:
          "The group responsible for the base, whose leads manage it. Needs a session, a token answers 403 token_not_allowed.",
      }),
  })
  .refine(
    ({ personal, responsibleGroup }) => !personal || !responsibleGroup,
    "Send either 'personal' or 'responsibleGroup'.",
  );
export const baseChangeSchema = z
  .strictObject({
    version: versionField,
    name: baseName.optional(),
    description: baseDescription.optional(),
    archived: z
      .boolean()
      .optional()
      .meta({ description: "true archives the base, false brings it back." }),
    responsibleGroupId: responsibleGroupIdField.optional(),
    timeZone: z.string().optional().meta({
      description:
        "Name of the IANA time zone database, such as Europe/Berlin. The formulas of the base are calculated again.",
    }),
  })
  .refine(
    ({ name, description, archived, responsibleGroupId, timeZone }) =>
      timeZone !== undefined ||
      name !== undefined ||
      description !== undefined ||
      archived !== undefined ||
      responsibleGroupId !== undefined,
    "Send 'name', 'description', 'archived', 'responsibleGroupId' or 'timeZone'.",
  );

const memberShape = teamspaceMemberSchema.shape;
export const baseMemberSchema = teamspaceMemberSchema.extend({
  email: memberShape.email.meta({
    description:
      "null unless a signed-in person who manages the base asks, always null for a token.",
  }),
  groups: z
    .array(
      memberShape.groups.element.extend({
        leads: z.boolean().meta({
          description:
            "Whether the account leads the group and the group is responsible for the base, so the account manages it.",
        }),
      }),
    )
    .meta({
      description:
        "The groups through which the account has a role here, by name.",
    }),
});
export const BASE_MEMBER_CORE_FIELDS = ["id", "name", "role"] as const;
export const baseMemberListQuerySchema = listQuery(
  Object.keys(baseMemberSchema.shape),
  BASE_MEMBER_CORE_FIELDS,
).extend({ q: placeMemberSearch });
export const baseMemberParamsSchema = baseParamsSchema.extend({
  accountId: z.uuid(),
});

export const baseTableSchema = z.object({
  id: z.uuid(),
  baseId: z.uuid(),
  name: z.string(),
  description,
  entryCount,
  pendingEntries: z.int().meta({
    description:
      "Number of its entries whose formulas are still to be calculated again, 0 as a rule. That happens in the background after a formula or something that formulas read has changed. The changes tell of the table when it is done, and every few seconds until then.",
  }),
  version: z.int().meta({ description: "Needed to change the table." }),
});
export const BASE_TABLE_CORE_FIELDS = ["id", "name"] as const;
export const baseTableListQuerySchema = listQuery(
  Object.keys(baseTableSchema.shape),
  BASE_TABLE_CORE_FIELDS,
);
export const baseTableCursorSchema = z.object({
  position: z.string().regex(/^-?\d+(\.\d+)?$/),
  id: z.uuid(),
});
export const baseTableCreationSchema = z.strictObject({
  name: baseName,
  description: baseDescription.default(""),
});
export const baseTableParamsSchema = baseParamsSchema.extend({
  tableId: z.uuid(),
});
export const baseTableChangeSchema = z
  .strictObject({
    version: versionField,
    name: baseName.optional(),
    description: baseDescription.optional(),
    after: z.uuid().nullable().optional().meta({
      description:
        "Another table of this base to stand directly behind, null for the front.",
    }),
  })
  .refine(
    ({ name, description, after }) =>
      name !== undefined || description !== undefined || after !== undefined,
    "Send 'name', 'description' or 'after'.",
  );
export const baseTableDuplicationSchema = z.strictObject({ name: baseName });

const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});
const BASES = "/api/v1/workspaces/{workspaceId}/bases";
const BASE = "/api/v1/bases/{baseId}";
const MEMBERS = `${BASE}/members`;
const MEMBER = `${MEMBERS}/{accountId}`;
const TABLES = `${BASE}/tables`;
const TABLE = `${TABLES}/{tableId}`;
const BY_A_PERSON =
  "Needs the permission to manage the base and a session, a token answers 403 token_not_allowed.";
const TABLE_RULE = `Needs the permission to manage the base. An archived base answers 409 base_archived. ${BASE_NOT_PROTECTED}`;

export const basesEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: BASES,
    summary: "The bases in a workspace",
    description:
      "Bases are places for structured data in tables. Only those the account may see, sorted by name, paged with limit and cursor. The bases in the personal area of the account and those it is invited to are among them, personalAreaId tells them apart. Without fields only id and name are returned.",
    params: workspaceParamsSchema,
    query: baseListQuerySchema,
    responses: {
      200: z.object({ data: z.array(baseSchema.partial()), nextCursor }),
    },
  },
  {
    method: "POST",
    path: BASES,
    summary: "Create a base",
    description:
      "Needs the permission to create bases in the workspace. The account becomes its manager, and with responsibleGroup that group gets its role. With personal it needs the permission to have a personal area instead, which arises with the first base; 403 also for a token that leaves personal areas out. It starts without tables.",
    params: workspaceParamsSchema,
    body: baseCreationSchema,
    responses: { 201: baseSchema },
  },
  {
    method: "GET",
    path: BASE,
    summary: "One base",
    description: "Archived or not, for everybody who may see it.",
    params: baseParamsSchema,
    responses: { 200: baseSchema },
  },
  {
    method: "PATCH",
    path: BASE,
    summary: "Change a base",
    description:
      "Renames, describes, archives, brings back or sets the time zone or the responsible group. Needs the permission to manage the base. 403 base_restricted while only others may change it, 409 base_locked for the name, the description and the time zone of a locked one. Without the former responsible group somebody who may manage it has to remain, otherwise 409. Returns it with its new version.",
    params: baseParamsSchema,
    body: baseChangeSchema,
    responses: { 200: baseSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: MEMBERS,
    summary: "The members of a base",
    description:
      "For everybody who may see it, sorted by name, paged with limit and cursor. Also accounts that are here only through a group. Every page also carries the roles a member can have.",
    params: baseParamsSchema,
    query: baseMemberListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(baseMemberSchema.partial()),
        nextCursor,
        roles: z
          .array(z.object({ id: z.uuid(), name: z.string() }))
          .meta({ description: "The one with the fewest permissions first." }),
      }),
    },
  },
  {
    method: "POST",
    path: MEMBERS,
    summary: "Add a member to a base",
    description: BY_A_PERSON,
    params: baseParamsSchema,
    body: teamspaceMemberCreationSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "PATCH",
    path: MEMBER,
    summary: "Change the role of a member of a base",
    description: `${BY_A_PERSON} Concerns the membership of its own, an account that is here only through groups answers 404. The last member who may manage the base keeps the role, otherwise 409.`,
    params: baseMemberParamsSchema,
    body: teamspaceMemberChangeSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "DELETE",
    path: MEMBER,
    summary: "Remove a member from a base",
    description: `${BY_A_PERSON} Removes the membership of its own, roles through groups stay. An account that is here only through groups answers 404. The last member who may manage the base stays, otherwise 409.`,
    params: baseMemberParamsSchema,
    responses: { 204: null },
    errors: [409],
  },
  ...placeGroupEndpoints(`${BASE}/groups`, baseParamsSchema, "base"),
  ...baseProtectionEndpoints(baseSchema),
  {
    method: "GET",
    path: TABLES,
    summary: "The tables of a base",
    description:
      "For everybody who may see the base, in their order, paged with limit and cursor. Without fields only id and name are returned.",
    params: baseParamsSchema,
    query: baseTableListQuerySchema,
    responses: {
      200: z.object({ data: z.array(baseTableSchema.partial()), nextCursor }),
    },
  },
  {
    method: "POST",
    path: TABLES,
    summary: "Create a table",
    description: `${TABLE_RULE} The table stands behind all others, without entries and with its first field Name.`,
    params: baseParamsSchema,
    body: baseTableCreationSchema,
    responses: { 201: baseTableSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: TABLE,
    summary: "One table",
    description: "For everybody who may see the base.",
    params: baseTableParamsSchema,
    responses: { 200: baseTableSchema },
  },
  {
    method: "PATCH",
    path: TABLE,
    summary: "Change a table",
    description: `${TABLE_RULE} Renames, describes and moves it. 400 invalid_after when after names the table itself or none of this base. Returns it with its version.`,
    params: baseTableParamsSchema,
    body: baseTableChangeSchema,
    responses: { 200: baseTableSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${TABLE}/duplicate`,
    summary: "Duplicate a table",
    description: `${TABLE_RULE} The copy stands directly behind the table, under the name sent, with its fields and options and without its entries and views. A link leads to the same table as before, without another side there, and one within the table to the copy. A formula of the copy reads the fields of the copy. Links to a table that the account may not see are left out, and so are lookups and formulas that need them.`,
    params: baseTableParamsSchema,
    body: baseTableDuplicationSchema,
    responses: { 201: baseTableSchema },
    errors: [409],
  },
  ...baseFieldEndpoints,
  ...baseEntryEndpoints,
  ...baseEntryQueryEndpoints,
  ...baseEntryFileEndpoints,
  ...baseCommentEndpoints,
  ...baseViewEndpoints,
  ...basePageFormEndpoints,
  ...baseLayoutEndpoints,
  ...baseAutomationEndpoints,
  ...baseWebhookEndpoints,
  ...baseButtonEndpoints,
  ...baseTrashEndpoints,
  ...baseHistoryEndpoints,
  ...baseImportEndpoints,
  ...baseExportEndpoints,
  ...appsEndpoints,
  ...appAccessEndpoints,
  ...appEntryEndpoints,
  ...appFormEndpoints,
];
