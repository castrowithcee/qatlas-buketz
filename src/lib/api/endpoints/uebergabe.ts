import { z } from "zod";
import { PAGE_MOVE_MAX_NAMED, PAGE_MOVE_MAX_PAGES } from "@/lib/pages/rules";
import { HANDOVER_MAX_PROJECTS } from "@/lib/projects/handover-rules";
import type { Endpoint } from "../contract";
import {
  movedPageSchema,
  ONE_TARGET,
  oneTarget,
  pagePlacePreviewSchema,
  targetShape,
} from "./projektwissen";
import { workspaceParamsSchema } from "./zugriff";

/** Several pages or own projects that go to another place together, all or nothing. */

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

const projects = <T extends z.ZodArray>(list: T) =>
  list.min(1).max(HANDOVER_MAX_PROJECTS).meta({
    description: "Projects in the personal area of the account.",
  });
const choiceShape = {
  managerIds: z.array(z.uuid()).min(1).max(100).meta({
    description:
      "Accounts of the workspace that manage each of the projects from then on.",
  }),
  responsibleGroup: z
    .strictObject({
      id: z.uuid().meta({ description: "A group the account is a member of." }),
      roleId: z.uuid().meta({
        description: "The role that all its members get in the projects.",
      }),
    })
    .nullable()
    .default(null)
    .meta({
      description:
        "The group responsible for the projects: whoever leads it manages them. null for none.",
    }),
};
export const projectHandoverSchema = z.strictObject({
  projects: projects(named),
  ...choiceShape,
});
export const projectHandoverPreviewRequestSchema = z.strictObject({
  projects: projects(ids),
  ...choiceShape,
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
      leaving: z.array(z.object({ id: z.uuid(), title: z.string() })).meta({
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

const ALL_OR_NOTHING =
  "All or nothing: 409 items_refused names in 'refused' which of them cannot take part and why.";
const PAGES_RULES = `Needs the permission to edit where each of the pages is and in the target, which lies in the same workspace and is not archived. ${ALL_OR_NOTHING} 409 for more than ${PAGE_MOVE_MAX_PAGES} pages with those below.`;
const HANDOVER_RULES = `Only the owner of the personal area may do it, in a session, a token answers 403 token_not_allowed. An account without the permission to create projects of the team has to name a manager who has it, otherwise 409, and cannot be a manager itself. ${ALL_OR_NOTHING}`;
const MOVE = "/api/v1/pages/move";
const HANDOVERS = "/api/v1/workspaces/{workspaceId}/project-handovers";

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
    errors: [409, 503],
  },
  {
    method: "POST",
    path: `${HANDOVERS}/preview`,
    summary: "What handing over own projects to the team would do",
    description: `What goes along, who gets access and who loses it. Changes nothing and is refused like the handover. ${HANDOVER_RULES}`,
    params: workspaceParamsSchema,
    body: projectHandoverPreviewRequestSchema,
    responses: { 200: projectHandoverPreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: HANDOVERS,
    summary: "Hand over own projects to the team",
    description: `Makes projects of a personal area projects of the team, for good. Id, contents, versions, history, files, comments and members with their roles stay. The owners of the workspace see them from then on. Shares of single pages end. ${HANDOVER_RULES}`,
    params: workspaceParamsSchema,
    body: projectHandoverSchema,
    responses: { 200: projectHandedOverSchema },
    errors: [409],
  },
];
