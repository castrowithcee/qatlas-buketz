import { z } from "zod";
import {
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  COPY_MAX_PAGES,
  PAGE_MOVE_MAX_NAMED,
  PAGE_MOVE_MAX_PAGES,
} from "@/lib/pages/rules";
import { HANDOVER_MAX_PLACES } from "@/lib/places/handover-rules";
import type { Endpoint } from "../contract";
import { shortIdField } from "./aufgaben";
import {
  LEAVES_AREA,
  movedPageSchema,
  ONE_TARGET,
  oneTarget,
  pagePlacePreviewSchema,
  targetShape,
  RESTRICTED_LEAVES,
} from "./projektwissen";
import { workspaceParamsSchema } from "./zugriff";

/** Several pages, own projects or own bases that go to another place together, or copies of pages, all or nothing. */

const named = z.array(
  z.strictObject({
    id: z.uuid(),
    version: z.int().min(1).max(999_999_999).meta({
      description: "The version this is based on.",
    }),
  }),
);
const ids = z.array(z.uuid());

const pages = <T extends z.ZodArray>(list: T) =>
  list.min(1).max(PAGE_MOVE_MAX_NAMED).meta({
    description:
      "The pages, each takes along what is below it. Of a page and one below it the upper one counts.",
  });
export const pagesMoveSchema = z
  .strictObject({ pages: pages(named), ...targetShape })
  .refine(oneTarget, ONE_TARGET);
export const pagesMovePreviewSchema = z
  .strictObject({ pages: pages(ids), ...targetShape })
  .refine(oneTarget, ONE_TARGET);
export const pagesMovedSchema = z.object({
  pages: z.array(z.uuid()).meta({
    description:
      "The topmost of the pages that have a new place, in their order there.",
  }),
  total: z
    .int()
    .meta({ description: "Number of pages that moved, subpages included." }),
  files: movedPageSchema.shape.files,
});
export const pagesCopiedSchema = z.object({
  pages: z
    .array(
      z.object({
        source: z.uuid(),
        id: z.uuid().meta({ description: "Of the copy." }),
      }),
    )
    .meta({
      description: "The topmost of the pages, in the order they are named in.",
    }),
  total: z.int().meta({
    description: "Number of pages that were created, subpages included.",
  }),
  files: z
    .int()
    .meta({ description: "Number of files that were copied with them." }),
});

const projects = <T extends z.ZodArray>(list: T) =>
  list.min(1).max(HANDOVER_MAX_PLACES).meta({
    description: "Projects in the personal area of the account.",
  });
const bases = <T extends z.ZodArray>(list: T) =>
  list.min(1).max(HANDOVER_MAX_PLACES).meta({
    description: "Bases in the personal area of the account.",
  });
const choiceShape = (what: "projects" | "bases") => ({
  managerIds: z
    .array(z.uuid())
    .min(1)
    .max(100)
    .meta({
      description: `Accounts of the workspace that manage each of the ${what} from then on.`,
    }),
  responsibleGroup: z
    .strictObject({
      id: z.uuid().meta({ description: "A group the account is a member of." }),
      roleId: z.uuid().meta({
        description: `The role that all its members get in the ${what}.`,
      }),
    })
    .nullable()
    .default(null)
    .meta({
      description: `The group responsible for the ${what}: whoever leads it manages them. null for none.`,
    }),
});
export const projectHandoverSchema = z.strictObject({
  projects: projects(named),
  ...choiceShape("projects"),
});
export const projectHandoverPreviewRequestSchema = z.strictObject({
  projects: projects(ids),
  ...choiceShape("projects"),
});
export const projectHandedOverSchema = z.object({
  projects: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      visible: z
        .boolean()
        .meta({ description: "Whether the account still sees it." }),
    }),
  ),
});
const { newReaders } = pagePlacePreviewSchema.shape;
const readers = (description: string) => newReaders.meta({ description });
export const projectHandoverPreviewSchema = z.object({
  projects: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      tasks: z.int(),
      pages: z.int(),
      files: z.int(),
      boards: z.int(),
    }),
  ),
  newReaders: readers(
    "Who sees one of the projects for the first time then, the owners of the workspace among them.",
  ),
  losingReaders: readers(
    "Who does not see one of the projects any more: the calling account, unless it is one of the managers, in the group or an owner of the workspace.",
  ),
  newHistoryReaders: readers(
    "Who sees the history and the earlier versions in one of the projects for the first time then. Empty when nobody does.",
  ),
  endingShares: pagePlacePreviewSchema.shape.endingShares.meta({
    description:
      "The shares of single pages in the projects. All of them end. total also counts those of pages in the trash.",
  }),
  tasks: z
    .object({
      newReaders: readers(
        "Members of the projects who see a task of another project of the team for the first time then.",
      ),
      losingReaders: readers(
        "Who has one of the tasks only in another personal area that the account sees, and loses it.",
      ),
      leaving: z
        .array(
          z.object({ id: z.uuid(), shortId: shortIdField, title: z.string() }),
        )
        .meta({
          description:
            "Tasks of the team that the account may not share. They leave the projects and stay where they are besides.",
        }),
      leavingHidden: z.int().meta({
        description: "How many more leave that the account does not see.",
      }),
      releasesAssignee: z.boolean().meta({
        description:
          "Whether a task belongs to nobody then, because its assignee may not edit it any more.",
      }),
    })
    .meta({ description: "What changes for tasks in several projects." }),
});

export const baseHandoverSchema = z.strictObject({
  bases: bases(named),
  ...choiceShape("bases"),
});
export const baseHandoverPreviewRequestSchema = z.strictObject({
  bases: bases(ids),
  ...choiceShape("bases"),
});
export const baseHandedOverSchema = z.object({
  bases: projectHandedOverSchema.shape.projects,
});
export const baseHandoverPreviewSchema = z.object({
  bases: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      tables: z.int(),
      entries: z.int(),
      files: z.int(),
    }),
  ),
  newReaders: readers(
    "Who sees one of the bases for the first time then, the owners of the workspace among them.",
  ),
  losingReaders: readers(
    "Who does not see one of the bases any more: the calling account, unless it is one of the managers, in the group or an owner of the workspace.",
  ),
  newHistoryReaders: readers(
    "Who sees the earlier versions of the files in one of the bases for the first time then. Empty when nobody does.",
  ),
  staysPrivate: z
    .object({
      fields: z
        .array(
          z.object({
            id: z.uuid(),
            name: z.string(),
            baseId: z.uuid(),
            tableId: z.uuid(),
            tableName: z.string(),
          }),
        )
        .meta({
          description:
            "Fields that link into a base there or read from one. They have no value for whoever does not see it.",
        }),
      links: z
        .int()
        .meta({ description: "Number of links of entries that lead there." }),
      files: z.int().meta({
        description: "Number of files at entries that lie there.",
      }),
    })
    .meta({
      description:
        "What leads into another personal place that the account sees and that stays one. Whoever does not see that place only learns that something is hidden.",
    }),
  endingAppAccess: z.int().meta({
    description:
      "How many people, groups and open invitations have access to an app over one of the bases, also to one in the trash. All of it ends.",
  }),
});

const ALL_OR_NOTHING =
  "All or nothing: 409 items_refused names in 'refused' which of them cannot take part and why.";
const PAGES_RULES = `Needs the permission to edit where each of the pages is and in the target, which lies in the same workspace and is not archived. ${ALL_OR_NOTHING} 403 page_restricted while only others may change one of them or a page below. ${RESTRICTED_LEAVES} ${LEAVES_AREA} 409 for more than ${PAGE_MOVE_MAX_PAGES} pages with those below.`;
const handoverRules = (what: string) =>
  `Only the owner of the personal area may do it, in a session, a token answers 403 token_not_allowed. An account without the permission to create ${what} of the team has to name a manager who has it, otherwise 409, and cannot be a manager itself. ${ALL_OR_NOTHING}`;
const MOVE = "/api/v1/pages/move";
const COPY = "/api/v1/pages/copy";
const HANDOVERS = "/api/v1/workspaces/{workspaceId}/project-handovers";
const BASE_HANDOVERS = "/api/v1/workspaces/{workspaceId}/base-handovers";

export const uebergabeEndpoints: Endpoint[] = [
  {
    method: "POST",
    path: `${MOVE}/preview`,
    summary: "What moving several pages to another place would do",
    description: `How many pages move, who gets access to one of them and who loses it. Changes nothing and is refused like the move. ${PAGES_RULES}`,
    body: pagesMovePreviewSchema,
    responses: { 200: pagePlacePreviewSchema },
    errors: [409, 503],
  },
  {
    method: "POST",
    path: MOVE,
    summary: "Move several pages to another place",
    description: `Moves them with all subpages and versions to the end of the top pages of a project, a teamspace or a personal area. Files that only these pages show go along, all others stay. Shares of the pages end. ${PAGES_RULES} It adds no version.`,
    body: pagesMoveSchema,
    responses: { 200: pagesMovedSchema },
    errors: [409, 503, 507],
  },
  {
    method: "POST",
    path: COPY,
    summary: "Copy pages to a place",
    description: `Creates new pages with title, labels, values of custom fields, symbol and current content of each and of all below it, at the end of the top pages of a project, a teamspace or a personal area. Versions, history, shares, locks and restrictions stay with the originals. For everybody who may see the pages and edit in the target, which lies in the same workspace and is not archived. The files that the pages show are copied along, those that the account sees and that the virus scan has released. References keep leading to the same objects, and one to something that the account does not see, or a mention of somebody who does not see the target, becomes a text. 409 for more than ${COPY_MAX_PAGES} pages with those below, and for more than ${COPY_MAX_FILES} files or ${COPY_MAX_BYTES} bytes together. 503 when there is no time to read the pages, when the storage fails or something changes meanwhile, and then nothing was created. Counts one change for each named page.`,
    body: pagesMovePreviewSchema,
    responses: { 201: pagesCopiedSchema },
    errors: [409, 503, 507],
  },
  {
    method: "POST",
    path: `${HANDOVERS}/preview`,
    summary: "What handing over own projects to the team would do",
    description: `What goes along, who gets access and who loses it. Changes nothing and is refused like the handover. ${handoverRules("projects")}`,
    params: workspaceParamsSchema,
    body: projectHandoverPreviewRequestSchema,
    responses: { 200: projectHandoverPreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: HANDOVERS,
    summary: "Hand over own projects to the team",
    description: `Makes projects of a personal area projects of the team, for good. Id, contents, versions, history, files, comments and members with their roles stay. The owners of the workspace see them from then on. Shares of single pages end. ${handoverRules("projects")}`,
    params: workspaceParamsSchema,
    body: projectHandoverSchema,
    responses: { 200: projectHandedOverSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${BASE_HANDOVERS}/preview`,
    summary: "What handing over own bases to the team would do",
    description: `What goes along, who gets access, who loses it, and what stays hidden from others. Changes nothing and is refused like the handover. ${handoverRules("bases")}`,
    params: workspaceParamsSchema,
    body: baseHandoverPreviewRequestSchema,
    responses: { 200: baseHandoverPreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: BASE_HANDOVERS,
    summary: "Hand over own bases to the team",
    description: `Makes bases of a personal area bases of the team, for good. Id, tables, entries, links, formulas, comments, files, versions and members with their roles stay. The owners of the workspace see them from then on. ${handoverRules("bases")}`,
    params: workspaceParamsSchema,
    body: baseHandoverSchema,
    responses: { 200: baseHandedOverSchema },
    errors: [409],
  },
];
