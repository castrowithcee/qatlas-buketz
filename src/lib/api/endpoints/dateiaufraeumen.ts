import { z } from "zod";
import {
  DISPENSABLE_LISTS,
  FILE_MOVE_MAX_ITEMS,
  QUIET_DAYS,
  USE_REASONS,
} from "@/lib/files/rules";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { fileSchema, fileUsageSchema } from "./dateien";
import { filesDeletedSchema } from "./dateipapierkorb";
import { personalParamsSchema } from "./persoenlich";
import { nextCursor, teamspaceParamsSchema } from "./projektwissen";
import {
  baseParamsSchema,
  projectParamsSchema,
  workspaceParamsSchema,
} from "./zugriff";

const usesSchema = z.object({
  state: z.string().nullable().meta({
    description:
      "null when nothing needs the file. Otherwise it stands for everything that is told here, and whoever deletes the file sends it to say that they know.",
  }),
  reasons: z.array(z.enum(USE_REASONS)).meta({
    description:
      "content: something shows, holds or links to it. comment: a comment does. earlier_version: an earlier version or change of something that can be brought back does. pending: an import or a guest of a board is about to. trash: something in the trash does, which could not be restored in full without it. Only of places the account sees.",
  }),
  items: z
    .array(
      fileUsageSchema.extend({
        kind: z
          .enum([
            ...fileUsageSchema.shape.kind.options,
            "app",
            "base",
            "project",
            "teamspace",
          ])
          .meta({
            description:
              "app is one of a base. base, project and teamspace stand for their own texts, such as a description.",
          }),
        reason: z.enum(["content", "comment", "earlier_version"]),
      }),
    )
    .meta({
      description:
        "The first objects that need it, as far as the account sees them. Nothing in the trash or pending is named.",
    }),
  more: z
    .int()
    .meta({ description: "How many further objects the account sees." }),
  hidden: z.int().meta({
    description:
      "Objects in places the account does not see. Nothing else is told about them.",
  }),
  elsewhere: z.boolean().meta({
    description:
      "Something needs it that is neither named nor counted, such as an earlier version in a place the account does not see.",
  }),
});

const dispensableFileShape = {
  id: z.uuid(),
  name: z.string(),
  contentType: fileSchema.shape.contentType,
  version: fileSchema.shape.version,
  updatedOn: fileSchema.shape.updatedOn,
  placeKind: z.enum(["project", "teamspace", "personal", "base"]),
  placeId: z.uuid(),
  placeName: z.string(),
  folderId: fileSchema.shape.folderId,
  size: z
    .number()
    .meta({ description: "In bytes, of all its versions together." }),
  oldVersions: z.int().meta({
    description:
      "Earlier versions that can be deleted. Not one that an import still needs.",
  }),
  oldSize: z.number().meta({ description: "Their size in bytes." }),
  opens: z.int().meta({
    description:
      "How often its content was delivered or its page opened, by whomever and by any way, public pages included. Today is only counted tomorrow. Not what happened in another place before it was moved, unless the account may see that history.",
  }),
  lastOpenedOn: z.string().nullable().meta({
    description:
      "Calendar date in UTC of the last day with one, null without any. Nobody learns who opened it.",
  }),
  uses: usesSchema,
};
const FIELDS = Object.keys(dispensableFileShape);
export const DISPENSABLE_FILE_FIELDS = FIELDS;
export const dispensableQuerySchema = listQuery(FIELDS, FIELDS).extend({
  list: z.enum(DISPENSABLE_LISTS).meta({
    description: `unused: nothing needs the file. archived: something does, but only in archived places. not_opened: neither opened nor uploaded nor moved for ${QUIET_DAYS} days, empty until opens have been counted for that long. old_versions: it has earlier versions.`,
  }),
});
export const dispensableCursorSchema = z.object({
  freed: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});

export const dispensableDeletionSchema = z.strictObject({
  files: z
    .array(
      z.strictObject({
        id: z.uuid(),
        usesState: z.string().max(100).nullish().meta({
          description:
            "The state of its uses as the account was shown them. Only needed for a file that something needs, and then it confirms that it may go all the same.",
        }),
      }),
    )
    .min(1)
    .max(FILE_MOVE_MAX_ITEMS),
});
export const versionDeletionSchema = z.strictObject({
  files: z
    .array(
      z.strictObject({
        id: z.uuid(),
        version: z.int().min(1).max(2_147_483_647).meta({
          description:
            "Its current version as the account was shown it. This one and all later ones stay.",
        }),
      }),
    )
    .min(1)
    .max(FILE_MOVE_MAX_ITEMS),
});

const KEPT = {
  not_found: "it does not exist for the account or is in the trash already",
  forbidden: "the account does not manage its place",
  archived: "it lies in an archived base",
  elsewhere: "it was moved just now",
};
const kept = (reasons: Record<string, string>) =>
  z
    .array(
      z.object({
        id: z.uuid(),
        reason: z.enum(Object.keys(reasons)).meta({
          description: Object.entries(reasons)
            .map(([reason, why]) => `${reason}: ${why}.`)
            .join(" "),
        }),
        uses: usesSchema.optional().meta({
          description: "As they are now, for used and uses_changed.",
        }),
      }),
    )
    .meta({ description: "Files that stay as they are, and why." });

export const dispensableDeletedSchema = z.object({
  deleted: filesDeletedSchema.shape.data,
  kept: kept({
    ...KEPT,
    used: "something needs it and no state was sent",
    uses_changed: "what needs it is not what the sent state stands for",
  }),
});
export const versionsDeletedSchema = z.object({
  deleted: z.array(
    z.object({
      id: z.uuid(),
      versions: z.int().meta({ description: "How many are gone." }),
      size: z.number().meta({ description: "Their size in bytes." }),
    }),
  ),
  kept: kept(KEPT),
});

const PERSONAL =
  "What only a personal area of somebody else needs looks unused, and nothing tells whether there is something: whoever offers a file for deletion says so every time.";
const list = (
  summary: string,
  who: string,
  path: string,
  params: Endpoint["params"],
): Endpoint => ({
  method: "GET",
  path: `${path}/file-cleanup`,
  summary,
  description: `${who} What frees the most space comes first: the size of all released versions, for old_versions that of the earlier ones. Paged with limit and cursor. Without files that the malware scan has not released or has blocked. ${PERSONAL}`,
  params,
  query: dispensableQuerySchema,
  responses: {
    200: z.object({
      data: z.array(z.object(dispensableFileShape).partial()),
      nextCursor,
      opensSince: z.string().meta({
        description:
          "Calendar date in UTC: the first day whose opens are complete.",
      }),
      total: z
        .object({
          files: z.int(),
          size: z.number().meta({
            description: "In bytes, what deleting all of the list would free.",
          }),
        })
        .optional()
        .meta({ description: "Of the whole list, only on the first page." }),
    }),
  },
});

const ofPlace = (
  place: "project" | "teamspace" | "personal area" | "base",
  path: string,
  params: Endpoint["params"],
) =>
  list(
    `Files of a ${place} that may not be needed any more`,
    `For whoever manages the ${place}.`,
    path,
    params,
  );

export const dateiaufraeumenEndpoints: Endpoint[] = [
  list(
    "Files of a workspace that may not be needed any more",
    "For owners, over all projects, teamspaces and bases of the team.",
    "/api/v1/workspaces/{workspaceId}",
    workspaceParamsSchema,
  ),
  ofPlace("project", "/api/v1/projects/{projectId}", projectParamsSchema),
  ofPlace(
    "teamspace",
    "/api/v1/teamspaces/{teamspaceId}",
    teamspaceParamsSchema,
  ),
  ofPlace(
    "personal area",
    "/api/v1/personal-areas/{personalId}",
    personalParamsSchema,
  ),
  ofPlace("base", "/api/v1/bases/{baseId}", baseParamsSchema),
  {
    method: "POST",
    path: "/api/v1/files/cleanup/delete",
    right: "delete",
    summary: "Move files that are not needed to the trash",
    description: `Needs the permission to manage and to edit in their places. Each file is checked again: one that something needs stays, unless the sent usesState stands for exactly what needs it now. All others go to the trash as with /api/v1/files/delete. ${PERSONAL} Counts one change for each file.`,
    body: dispensableDeletionSchema,
    responses: { 200: dispensableDeletedSchema },
  },
  {
    method: "POST",
    path: "/api/v1/files/cleanup/delete-versions",
    right: "delete",
    summary: "Delete earlier versions of files",
    description:
      "Needs the permission to manage and to edit in their places. For good, not into the trash: the released versions before the current one. The current one stays, and so does a later one that the malware scan has not released, and one that an import still needs. The space is free within an hour or two. Counts one change for each file.",
    body: versionDeletionSchema,
    responses: { 200: versionsDeletedSchema },
  },
];
