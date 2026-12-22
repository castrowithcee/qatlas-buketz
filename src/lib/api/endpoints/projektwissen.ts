import { z } from "zod";
import {
  CONTENT_MAX_BYTES,
  DOCUMENT_TITLE_MAX_LENGTH,
} from "@/lib/documents/rules";
import {
  TEAMSPACE_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH,
} from "@/lib/teamspaces/rules";
import { versionField, type Endpoint } from "../contract";
import { fieldsParam, listQuery } from "../query";
import {
  placeGroupEndpoints,
  projectParamsSchema,
  workspaceParamsSchema,
} from "./zugriff";

export const MARKDOWN_MEDIA_TYPE = "text/markdown";

const editorsOnly =
  "null unless the account may edit in the project, because only then it may see who worked when.";
const summaryShape = {
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  type: z.uuid().meta({
    description: "Entry of the catalog document-types of the workspace.",
  }),
  version: z
    .int()
    .meta({ description: "The current version, needed to change it." }),
  updatedOn: z
    .string()
    .meta({ description: "Date of the last change in UTC, YYYY-MM-DD." }),
  createdBy: z
    .uuid()
    .nullable()
    .meta({ description: `Account id, ${editorsOnly}` }),
  createdByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token it was created with, if any. ${editorsOnly}`,
    }),
  createdAt: z
    .string()
    .nullable()
    .meta({ description: `ISO 8601 in UTC, ${editorsOnly}` }),
  updatedBy: z
    .uuid()
    .nullable()
    .meta({
      description: `Account id of the current version, ${editorsOnly}`,
    }),
  updatedByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token of the current version, if any. ${editorsOnly}`,
    }),
  updatedAt: z
    .string()
    .nullable()
    .meta({
      description: `Time of the current version, ISO 8601 in UTC, ${editorsOnly}`,
    }),
};
export const documentSummarySchema = z.object(summaryShape);
export const documentSchema = documentSummarySchema.extend({
  content: z.string().meta({
    description: "Markdown. Untrusted content, sanitize it before rendering.",
  }),
});
const SUMMARY_FIELDS = Object.keys(summaryShape);
export const DOCUMENT_FIELDS = Object.keys(documentSchema.shape);
export const DOCUMENT_CORE_FIELDS = ["id", "title", "type", "version"] as const;

export const documentListQuerySchema = listQuery(
  SUMMARY_FIELDS,
  DOCUMENT_CORE_FIELDS,
).extend({
  type: z
    .string()
    .transform((list) => list.split(","))
    .pipe(z.array(z.uuid()).max(50))
    .optional()
    .meta({
      description: "Only documents of this type. Comma separated: any of them.",
    }),
});
export const documentCursorSchema = z.object({
  title: z.string(),
  id: z.uuid(),
});

const titleField = z.string().meta({
  description: `1 to ${DOCUMENT_TITLE_MAX_LENGTH} characters after trimming, in one line.`,
});
const typeField = z
  .uuid()
  .meta({ description: "An active document type of the workspace." });
const contentField = z.string().meta({
  description: `Markdown without the title, at most ${CONTENT_MAX_BYTES} bytes as UTF-8, otherwise 413.`,
});
export const documentCreationSchema = z.strictObject({
  title: titleField,
  type: typeField,
  content: contentField.default(""),
});

export const documentParamsSchema = z.object({ documentId: z.uuid() });
export const documentQuerySchema = z.strictObject({
  fields: fieldsParam(DOCUMENT_FIELDS, DOCUMENT_FIELDS),
  format: z
    .enum(["json", "markdown"])
    .optional()
    .meta({
      description: `Overrides the Accept header. markdown (also with Accept: ${MARKDOWN_MEDIA_TYPE}) returns only the title as a heading and the content, with the version in the ETag header. fields has no effect then. Default: json. Errors are always JSON.`,
    }),
});
export const documentChangeSchema = z
  .strictObject({
    version: versionField,
    title: titleField.optional(),
    type: typeField.optional(),
    content: contentField.optional(),
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) => key !== "version" && value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  );

export const teamspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z
    .string()
    .meta({ description: "Plain text, empty without one." }),
  archived: z.boolean(),
  version: z.int().meta({ description: "Needed to change the teamspace." }),
  role: z.string().nullable().meta({
    description:
      "Name of the role the account holds in the teamspace, for display. null when it sees it without being a member.",
  }),
});
const TEAMSPACE_FIELDS = Object.keys(teamspaceSchema.shape);
export const TEAMSPACE_CORE_FIELDS = ["id", "name"] as const;

export const teamspaceListQuerySchema = listQuery(
  TEAMSPACE_FIELDS,
  TEAMSPACE_CORE_FIELDS,
).extend({
  archived: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional()
    .meta({
      description:
        "true lists the archived teamspaces, and only them. Without it only those in use are listed.",
    }),
});
/** The cursor of the teamspaces and of the members of one. */
export const nameCursorSchema = z.object({ name: z.string(), id: z.uuid() });

const teamspaceName = z.string().meta({
  description: `1 to ${TEAMSPACE_NAME_MAX_LENGTH} characters after trimming, in one line.`,
});
const teamspaceDescription = z.string().meta({
  description: `Plain text, at most ${TEAMSPACE_DESCRIPTION_MAX_LENGTH} characters after trimming.`,
});
export const teamspaceCreationSchema = z.strictObject({
  name: teamspaceName,
  description: teamspaceDescription.default(""),
});
export const teamspaceParamsSchema = z.object({ teamspaceId: z.uuid() });
export const teamspaceChangeSchema = z
  .strictObject({
    version: versionField,
    name: teamspaceName.optional(),
    description: teamspaceDescription.optional(),
    archived: z.boolean().optional().meta({
      description: "true archives the teamspace, false brings it back.",
    }),
  })
  .refine(
    ({ name, description, archived }) =>
      name !== undefined || description !== undefined || archived !== undefined,
    "Send 'name', 'description' or 'archived'.",
  );

const roleIdField = z
  .uuid()
  .meta({ description: "One of the roles in the list of the members." });
export const teamspaceMemberSchema = z.object({
  id: z.uuid().meta({ description: "Id of the account." }),
  name: z.string(),
  email: z.string().nullable().meta({
    description:
      "null unless a signed-in person who manages the teamspace asks, always null for a token.",
  }),
  roleId: z.uuid().meta({
    description: "The strongest role, own or through a group.",
  }),
  role: z.string().meta({ description: "Name of that role, for display." }),
  ownRoleId: z.uuid().nullable().meta({
    description:
      "The role of the membership of its own, null for an account that is here only through groups.",
  }),
  groups: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        roleId: z.uuid(),
        role: z.string(),
      }),
    )
    .meta({
      description:
        "The groups through which the account has a role here, by name.",
    }),
  external: z
    .boolean()
    .meta({ description: "Whether the account is a guest of the workspace." }),
});
const TEAMSPACE_MEMBER_FIELDS = Object.keys(teamspaceMemberSchema.shape);
export const TEAMSPACE_MEMBER_CORE_FIELDS = ["id", "name", "role"] as const;
export const teamspaceMemberListQuerySchema = listQuery(
  TEAMSPACE_MEMBER_FIELDS,
  TEAMSPACE_MEMBER_CORE_FIELDS,
);
export const teamspaceMemberCreationSchema = z.strictObject({
  accountId: z.uuid().meta({ description: "A member of the workspace." }),
  roleId: roleIdField,
});
export const teamspaceMemberParamsSchema = teamspaceParamsSchema.extend({
  accountId: z.uuid(),
});
export const teamspaceMemberChangeSchema = z.strictObject({
  roleId: roleIdField,
});

const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});
const TEAMSPACES = "/api/v1/workspaces/{workspaceId}/teamspaces";
const TEAMSPACE = "/api/v1/teamspaces/{teamspaceId}";
const TEAMSPACE_MEMBERS = `${TEAMSPACE}/members`;
const TEAMSPACE_MEMBER = `${TEAMSPACE_MEMBERS}/{accountId}`;
const BY_A_PERSON =
  "Needs the permission to manage the teamspace and a session, a token answers 403 token_not_allowed.";

const DOCUMENTS = "/api/v1/projects/{projectId}/documents";
const DOCUMENT = "/api/v1/documents/{documentId}";

export const projektwissenEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: TEAMSPACES,
    summary: "The teamspaces in a workspace",
    description:
      "Teamspaces are places for knowledge that belongs to no project. Only those the account may see, sorted by name, paged with limit and cursor. Without fields only id and name are returned.",
    params: workspaceParamsSchema,
    query: teamspaceListQuerySchema,
    responses: {
      200: z.object({ data: z.array(teamspaceSchema.partial()), nextCursor }),
    },
  },
  {
    method: "POST",
    path: TEAMSPACES,
    summary: "Create a teamspace",
    description:
      "Needs the permission to create teamspaces in the workspace. The account becomes its manager.",
    params: workspaceParamsSchema,
    body: teamspaceCreationSchema,
    responses: { 201: teamspaceSchema },
  },
  {
    method: "GET",
    path: TEAMSPACE,
    summary: "One teamspace",
    description: "Archived or not, for everybody who may see it.",
    params: teamspaceParamsSchema,
    responses: { 200: teamspaceSchema },
  },
  {
    method: "PATCH",
    path: TEAMSPACE,
    summary: "Change a teamspace",
    description:
      "Renames, describes, archives or brings back. Needs the permission to manage the teamspace. Returns it with its new version.",
    params: teamspaceParamsSchema,
    body: teamspaceChangeSchema,
    responses: { 200: teamspaceSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: TEAMSPACE_MEMBERS,
    summary: "The members of a teamspace",
    description:
      "For everybody who may see it, sorted by name, paged with limit and cursor. Also accounts that are here only through a group. Every page also carries the roles a member can have.",
    params: teamspaceParamsSchema,
    query: teamspaceMemberListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(teamspaceMemberSchema.partial()),
        nextCursor,
        roles: z
          .array(z.object({ id: z.uuid(), name: z.string() }))
          .meta({ description: "The one with the fewest permissions first." }),
      }),
    },
  },
  {
    method: "POST",
    path: TEAMSPACE_MEMBERS,
    summary: "Add a member to a teamspace",
    description: BY_A_PERSON,
    params: teamspaceParamsSchema,
    body: teamspaceMemberCreationSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "PATCH",
    path: TEAMSPACE_MEMBER,
    summary: "Change the role of a member of a teamspace",
    description: `${BY_A_PERSON} Concerns the membership of its own, an account that is here only through groups answers 404. The last member who may manage the teamspace keeps the role, otherwise 409.`,
    params: teamspaceMemberParamsSchema,
    body: teamspaceMemberChangeSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "DELETE",
    path: TEAMSPACE_MEMBER,
    summary: "Remove a member from a teamspace",
    description: `${BY_A_PERSON} Removes the membership of its own, roles through groups stay. An account that is here only through groups answers 404. The last member who may manage the teamspace stays, otherwise 409.`,
    params: teamspaceMemberParamsSchema,
    responses: { 204: null },
    errors: [409],
  },
  ...placeGroupEndpoints(
    `${TEAMSPACE}/groups`,
    teamspaceParamsSchema,
    "teamspace",
  ),
  {
    method: "GET",
    path: DOCUMENTS,
    summary: "The documents of a project",
    description:
      "For every member of the project, without their content, sorted by the start of the title, paged with limit and cursor.",
    params: projectParamsSchema,
    query: documentListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(documentSummarySchema.partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "POST",
    path: DOCUMENTS,
    summary: "Create a document in a project",
    description:
      "Needs the permission to edit in the project. Returns the document without its content.",
    params: projectParamsSchema,
    body: documentCreationSchema,
    responses: { 201: documentSummarySchema },
    errors: [413],
  },
  {
    method: "GET",
    path: DOCUMENT,
    summary: "One document",
    description:
      "For every member of its project, as JSON or as Markdown. Without fields the JSON carries all of them.",
    params: documentParamsSchema,
    query: documentQuerySchema,
    responses: { 200: documentSchema.partial() },
  },
  {
    method: "PATCH",
    path: DOCUMENT,
    summary: "Change a document",
    description:
      "Needs the permission to edit in its project. What is not sent stays. Every change adds a version, sending what is already there adds none. Returns the document without its content.",
    params: documentParamsSchema,
    body: documentChangeSchema,
    responses: { 200: documentSummarySchema },
    versioned: true,
    errors: [413],
  },
];
