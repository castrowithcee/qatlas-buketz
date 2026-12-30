import { z } from "zod";
import { PERSONAL_EXPORT_STATUSES } from "@/lib/export/personal-export-rules";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import {
  FILE_SEARCH,
  FILE_UPLOAD,
  fileListQuerySchema,
  filePageSchema,
  fileSchema,
  fileSearchQuerySchema,
  placeFileCreationQuerySchema,
} from "./dateien";
import {
  pageTrash,
  placePages,
  teamspaceMemberChangeSchema,
  teamspaceMemberCreationSchema,
  teamspaceMemberSchema,
} from "./projektwissen";
import { workspaceParamsSchema } from "./zugriff";
import { placeMemberSearch } from "./people-search";

export const personalParamsSchema = z.object({ personalId: z.uuid() });
export const personalMemberParamsSchema = personalParamsSchema.extend({
  accountId: z.uuid(),
});

export const personalSchema = z.object({
  id: z.uuid(),
  name: z.string().meta({
    description:
      "Persönlicher Bereich, for everybody but its owner with the name of the owner.",
  }),
  own: z
    .boolean()
    .meta({ description: "Whether it is the one of the calling account." }),
  owner: z.object({ id: z.uuid(), name: z.string() }).nullable().meta({
    description:
      "A deleted account stays the owner and is called 'Gelöschtes Konto'.",
  }),
  role: z.string().meta({
    description: "Name of the role the account holds in it, for display.",
  }),
  canEdit: z.boolean().meta({
    description:
      "false also for the owner while they may not have a personal area, such as when they are a guest.",
  }),
});

const memberShape = teamspaceMemberSchema.shape;
export const personalMemberSchema = z.object({
  id: memberShape.id,
  name: memberShape.name,
  email: memberShape.email.meta({
    description:
      "null unless the owner asks in a session, always null for a token.",
  }),
  roleId: memberShape.roleId.meta({ description: "The role in the area." }),
  role: memberShape.role,
  external: memberShape.external,
});
const PERSONAL_MEMBER_FIELDS = Object.keys(personalMemberSchema.shape);
export const PERSONAL_MEMBER_CORE_FIELDS = ["id", "name", "role"] as const;
export const personalMemberListQuerySchema = listQuery(
  PERSONAL_MEMBER_FIELDS,
  PERSONAL_MEMBER_CORE_FIELDS,
).extend({ q: placeMemberSearch });

const instant = (description: string) =>
  z.iso.datetime().nullable().meta({ description });
export const personalExportSchema = z.object({
  status: z.enum(PERSONAL_EXPORT_STATUSES).meta({
    description:
      "pending while it waits or is being made, ready when the archive can be fetched, failed when it could not be made. Start a new one then.",
  }),
  createdAt: z.iso.datetime(),
  finishedAt: instant("null while it is pending."),
  expiresAt: instant(
    "Until when the archive can be fetched, 24 hours after it was finished. null unless it is ready.",
  ),
  size: z
    .int()
    .nullable()
    .meta({ description: "Of the archive in bytes, null unless it is ready." }),
});

const OWN_EXPORT = "/api/v1/workspaces/{workspaceId}/personal-area/export";
const FOR_THE_OWNER =
  "It is always about the own area: nobody reaches the export of somebody else, neither owners of the workspace nor accounts that are invited. 404 without an own area, for a token that leaves personal areas out and for one that does not reach the whole workspace. An account that may no longer have a personal area can still export the one it had, as long as it is a member.";

const AREA = "/api/v1/personal-areas/{personalId}";
const FILES = `${AREA}/files`;
const MEMBERS = `${AREA}/members`;
const MEMBER = `${MEMBERS}/{accountId}`;
const BY_THE_OWNER =
  "Only the owner may do it, in a session, a token answers 403 token_not_allowed.";

export const persoenlichEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/personal-areas",
    summary: "The personal areas of a workspace that the account sees",
    description:
      "A personal area holds the pages, files and boards of one member of a workspace. Nobody else sees it without an invitation, owners of the workspace neither. The own one first, once it was opened, then those the account is invited to.",
    params: workspaceParamsSchema,
    responses: {
      200: z.object({
        data: z.array(personalSchema),
        canOpen: z.boolean().meta({
          description:
            "Whether the account may have one of its own, also when there is none yet.",
        }),
      }),
    },
  },
  {
    method: "PUT",
    path: "/api/v1/workspaces/{workspaceId}/personal-area",
    summary: "Open the own personal area in a workspace",
    description:
      "Creates it the first time, afterwards it returns the same one. 403 for an account that has none and may not have one, such as a guest, and for a token that leaves personal areas out.",
    params: workspaceParamsSchema,
    responses: { 200: personalSchema },
  },
  {
    method: "POST",
    path: OWN_EXPORT,
    right: "export",
    summary: "Export the own personal area with its projects and bases",
    description: `Starts an export that is made in the background, one per account and workspace. 409 while one is pending. A former one is deleted with its archive. It holds the projects and bases of the area too, and the own direct messages in the workspace, unless a token starts it, whatever its level for the chat. It is made with the token that started it and ends when that is revoked or expires. ${FOR_THE_OWNER}`,
    params: workspaceParamsSchema,
    limit: "exports",
    responses: { 201: personalExportSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: OWN_EXPORT,
    right: "export",
    summary: "How the export of the own personal area stands",
    description: `404 also when there is none, or no longer. ${FOR_THE_OWNER}`,
    params: workspaceParamsSchema,
    responses: { 200: personalExportSchema },
  },
  {
    method: "DELETE",
    path: OWN_EXPORT,
    right: "export",
    summary: "Discard the export of the own personal area",
    description: `Ends one that is still pending. From then on the archive cannot be fetched any more, and it is deleted from the storage soon after. ${FOR_THE_OWNER}`,
    params: workspaceParamsSchema,
    responses: { 204: null },
  },
  {
    method: "GET",
    path: `${OWN_EXPORT}/content`,
    right: "export",
    summary: "Download the export of the own personal area as a ZIP",
    description: `404 unless it is ready. Takes Range. The archive holds the pages, boards, files, projects, tasks and bases of the area, also what others have added to it. export.json, boards/, files/ and missing.json are those of the export of a workspace as an archive, about the area alone: personalArea names it, pages, boards, folders and files that lie in it directly have its id as personalId, folders and files of a base the id of that as baseId, and catalogs and custom fields are only there as far as something names them. taskReferences lists the tasks of the team that an own project only shows, as { id, projects: [{ id, section, position }] } without anything else of them. Other objects of the team only appear as the id or title that a page or task of the area names. bases lists the bases as { id, name, path }: at the path is each as base.json of its own export, whose paths of files count from the top of the archive, and beside it a folder with a CSV per table. Of a file in another place it has no path, because the archive only has the files of the area. What a base leads to outside of itself is told by its name, and of what the account does not see only the number. directMessages lists the own direct conversations in the workspace with their messages, threads and reactions, hidden ones included, and chat/ has each as Markdown at the path that it names. The files of their messages are below files/ like all others. Made with a token it has none, and notIncluded.directMessages is true then. tasks/ has the tasks of every project as CSV, without those of the team, and pages/ the pages of the area and of every project as an archive of pages each, with Markdown and HTML. The imports of tasks, of pages and of bases read them again, that of a base within its limits and without what it tells that it leaves out. What is in the trash is not part of it. The archive may need ZIP64. ${FOR_THE_OWNER}`,
    params: workspaceParamsSchema,
    limit: "exports",
    responses: { 200: "binary" },
  },
  {
    method: "GET",
    path: AREA,
    summary: "One personal area",
    description:
      "404 for everybody who is neither its owner nor invited, owners of the workspace too.",
    params: personalParamsSchema,
    responses: { 200: personalSchema },
  },
  {
    method: "GET",
    path: MEMBERS,
    summary: "Who sees a personal area",
    description:
      "The owner and whoever they invited, sorted by name, paged with limit and cursor. For everybody who sees it. Every page also carries the roles an invited account can have.",
    params: personalParamsSchema,
    query: personalMemberListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(personalMemberSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
        roles: z
          .array(z.object({ id: z.uuid(), name: z.string() }))
          .meta({ description: "The one with the fewest permissions first." }),
      }),
    },
  },
  {
    method: "POST",
    path: MEMBERS,
    summary: "Invite an account into a personal area",
    description: `${BY_THE_OWNER} A member of the workspace, guests included. No role that manages, and no groups.`,
    params: personalParamsSchema,
    body: teamspaceMemberCreationSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "PATCH",
    path: MEMBER,
    summary: "Change the role of an invited account",
    description: BY_THE_OWNER,
    params: personalMemberParamsSchema,
    body: teamspaceMemberChangeSchema,
    responses: { 204: null },
  },
  {
    method: "DELETE",
    path: MEMBER,
    summary: "End the invitation of an account",
    description: BY_THE_OWNER,
    params: personalMemberParamsSchema,
    responses: { 204: null },
  },
  ...placePages(
    "personal area",
    `${AREA}/pages`,
    personalParamsSchema,
    async () =>
      (await import("@/app/api/v1/personal-areas/[personalId]/pages/route"))
        .POST,
  ),
  pageTrash("personal area", `${AREA}/trash/pages`, personalParamsSchema),
  {
    method: "GET",
    path: FILES,
    summary: "The files of a personal area",
    description:
      "For everybody who may see it, without their content, sorted by the start of the name, paged with limit and cursor.",
    params: personalParamsSchema,
    query: fileListQuerySchema,
    responses: { 200: filePageSchema },
  },
  {
    method: "GET",
    path: `${FILES}/search`,
    summary: "Search the files of a personal area by name",
    description: `For everybody who may see it. ${FILE_SEARCH}`,
    params: personalParamsSchema,
    query: fileSearchQuerySchema,
    limit: "search",
    responses: { 200: filePageSchema },
  },
  {
    method: "POST",
    path: FILES,
    summary: "Upload a file into a personal area",
    description: `Needs the permission to edit in it. ${FILE_UPLOAD}`,
    params: personalParamsSchema,
    query: placeFileCreationQuerySchema,
    body: "binary",
    responses: { 201: fileSchema },
    errors: [413, 507],
  },
];
