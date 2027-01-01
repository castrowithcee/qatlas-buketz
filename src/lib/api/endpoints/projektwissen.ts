import { z } from "zod";
import { FIELD_TYPES } from "@/lib/fields/value";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import { LOSS_KINDS } from "@/lib/pages/format/loss-kinds";
import {
  BLOCK_DIFFERENCES,
  CONTENT_MAX_BYTES,
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  COPY_MAX_PAGES,
  PAGE_MOVE_MAX_PAGES,
  PAGE_EDITORS_MAX,
  PAGE_PROTECTIONS,
  PAGE_TITLE_MAX_LENGTH,
  VERSION_REASONS,
} from "@/lib/pages/rules";
import {
  UNAVAILABLE_REASONS,
  URL_MAX_LENGTH,
} from "@/lib/link-previews/protocol";
import {
  TEAMSPACE_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH,
} from "@/lib/teamspaces/rules";
import { versionField, type Endpoint } from "../contract";
import { customFieldsChangeSchema, customFieldsSchema } from "../custom-fields";
import { anyOf, orNone } from "../params";
import { fieldsParam, listQuery } from "../query";
import { mentionFormat } from "./mention-format";
import { actorSchema, entryOrder, versionNumber } from "./aufgaben";
import { pageReviewEndpoints, pageReviewSchema } from "./page-reviews";
import { linksFieldSchema } from "./verweise";
import {
  placeGroupEndpoints,
  projectParamsSchema,
  responsibleGroupFilter,
  responsibleGroupIdField,
  responsibleGroupSchema,
  workspaceParamsSchema,
} from "./zugriff";
import { placeMemberSearch } from "./people-search";

export const MARKDOWN_MEDIA_TYPE = "text/markdown";

export const linkPreviewSchema = z.object({
  id: z.uuid(),
  status: z.enum(["loading", "ready", "unavailable"]),
  reason: z
    .enum([...UNAVAILABLE_REASONS, "fetch-failed", "disabled"])
    .nullable()
    .meta({ description: "Why the page is unavailable, null otherwise." }),
  reloading: z
    .boolean()
    .meta({ description: "A ready preview is being loaded again." }),
  title: z.string().nullable(),
  description: z.string().nullable(),
  siteName: z.string().nullable(),
  hasImage: z.boolean(),
  hasIcon: z.boolean(),
  fetchedOn: z
    .string()
    .nullable()
    .meta({ description: "Date of the last load in UTC, YYYY-MM-DD." }),
});

const addressField = z.string().max(URL_MAX_LENGTH).meta({
  description:
    "An http or https address on port 80 or 443, without user or password. The fragment is ignored.",
});
export const linkPreviewRequestSchema = z.strictObject({
  url: addressField,
  reload: z.boolean().optional().meta({
    description: "Load an existing preview again, at most once a minute.",
  }),
});
export const linkPreviewParamsSchema = z.object({
  workspaceId: z.uuid(),
  previewId: z.uuid(),
});
export const linkPreviewAssetParamsSchema = linkPreviewParamsSchema.extend({
  asset: z.enum(["image", "icon"]),
});

const LINK_PREVIEWS = "/api/v1/workspaces/{workspaceId}/link-previews";

const historyOnly =
  "null unless the account may see the history in the place, because only then it may see who worked when. Also null for what stays with the history of another place, see PUT /api/v1/pages/{pageId}/place.";
const pageShape = {
  id: z.uuid(),
  projectId: z.uuid().nullable().meta({
    description: "The project the page lies in, null elsewhere.",
  }),
  teamspaceId: z.uuid().nullable().meta({
    description: "The teamspace the page lies in, null elsewhere.",
  }),
  personalId: z.uuid().nullable().meta({
    description: "The personal area the page lies in, null elsewhere.",
  }),
  parentId: z
    .uuid()
    .nullable()
    .meta({ description: "null for a top page of its place." }),
  title: z.string(),
  labels: z.array(z.uuid()).meta({
    description:
      "Entries of the catalog labels of the workspace, in its order, inactive ones too.",
  }),
  type: z.uuid().meta({
    deprecated: true,
    description:
      "Use labels. The first of them as an entry of the catalog page-types, without any the entry in front, which is that of pages without a label.",
  }),
  customFields: customFieldsSchema,
  protection: z.enum(PAGE_PROTECTIONS).meta({
    description:
      "locked: against changes by mistake. Title, labels, values of custom fields, content, symbol and the views of bases made for the page cannot be changed by anybody, an attempt answers 409 page_locked. restricted: only the people and groups on its list change it, for all others that answers 403 page_restricted. Where a page is both, those on the list get locked and all others restricted. Only of the page itself: GET /api/v1/pages/{pageId}/protection also tells of a page above that covers it. Other states may be added.",
  }),
  version: z
    .int()
    .meta({ description: "The current version, needed to change it." }),
  revision: z.int().min(0).meta({
    description:
      "The current revision of the content, needed to change that. It counts apart from the version.",
  }),
  hasChildren: z.boolean().meta({ description: "Whether it has subpages." }),
  updatedOn: z.string().meta({
    description:
      "Date of the last change of title, labels or values of custom fields in UTC, YYYY-MM-DD.",
  }),
  createdOn: z
    .string()
    .meta({ description: "Date of the creation in UTC, YYYY-MM-DD." }),
  createdBy: z
    .uuid()
    .nullable()
    .meta({ description: `Account id, ${historyOnly}` }),
  createdByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token it was created with, if any. ${historyOnly}`,
    }),
  createdAt: z
    .string()
    .nullable()
    .meta({ description: `ISO 8601 in UTC, ${historyOnly}` }),
  updatedBy: z
    .uuid()
    .nullable()
    .meta({
      description: `Account id of the current version, ${historyOnly}`,
    }),
  updatedByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token of the current version, if any. ${historyOnly}`,
    }),
  updatedAt: z
    .string()
    .nullable()
    .meta({
      description: `Time of the current version, ISO 8601 in UTC, ${historyOnly}`,
    }),
};
export const pageSchema = z.object(pageShape);
export const PAGE_RESPONSE_FIELDS = Object.keys(pageShape);
export const PAGE_CORE_FIELDS = [
  "id",
  "title",
  "type",
  "version",
  "hasChildren",
] as const;

/** What stands beside a name. */
export const shownSymbolSchema = z
  .object({
    icon: z.string().nullable().meta({
      description: "Name of an icon of Lucide, null without one.",
    }),
    color: z.string().nullable().meta({ description: "#rrggbb, or null." }),
    imageId: z.uuid().nullable().meta({
      description:
        "Set when an image is shown instead of the icon. The address of the object plus /symbol/image has its content.",
    }),
  })
  .nullable();

const listedPageSchema = pageSchema.extend({
  symbol: shownSymbolSchema.meta({
    description: "What stands beside the title, null without a symbol.",
  }),
  lastChange: z
    .object({
      on: z.string().meta({ description: "Date in UTC, YYYY-MM-DD." }),
      at: z
        .string()
        .nullable()
        .meta({ description: `ISO 8601 in UTC, ${historyOnly}` }),
      by: actorSchema.nullable().meta({
        description: `Also null when it is not known who changed the content. ${historyOnly}`,
      }),
    })
    .meta({
      description: "The last change of the page, its content included.",
    }),
});
export const pageListQuerySchema = listQuery(
  Object.keys(listedPageSchema.shape),
  PAGE_CORE_FIELDS,
).extend({
  parent: z.uuid().optional().meta({
    description:
      "The children of this page of the place. Without it the top pages of the place.",
  }),
  label: anyOf(
    orNone,
    "Only pages with this label, none for those without any.",
  ),
  type: anyOf(
    z.uuid(),
    "Use label. Only pages that have the label of this page type.",
  ).meta({ deprecated: true }),
});

export const titleField = z.string().meta({
  description: `1 to ${PAGE_TITLE_MAX_LENGTH} characters after trimming, in one line.`,
});
const labelsField = z.array(z.uuid()).max(100).optional();
const typeField = z.uuid().nullable().optional();
const IGNORED_TYPE = "Does not count when labels are sent.";
/** Of a new page. */
const newLabelsShape = {
  labels: labelsField.meta({ description: "Active labels of the workspace." }),
  type: typeField.meta({
    deprecated: true,
    description: `Use labels. An active page type of the workspace, whose label the page gets. ${IGNORED_TYPE}`,
  }),
};
const contentField = z.string().meta({
  description: `Markdown without the title, at most ${CONTENT_MAX_BYTES} bytes as UTF-8, otherwise 413. ${mentionFormat("/api/v1/pages/{pageId}/mentionable")} An account it does not list is refused like any other object that is not seen.`,
});
export const pageCreationSchema = z.strictObject({
  title: titleField,
  ...newLabelsShape,
  customFields: customFieldsChangeSchema.meta({
    description:
      "Values by fieldId, of the fields of the workspace and of the project the page lies in. An archived field takes none.",
  }),
  content: contentField.default(""),
  parentId: z.uuid().nullable().optional().meta({
    description:
      "Makes it a subpage of this page of the same place. It stands at the end of its level.",
  }),
});

export const pageParamsSchema = z.object({ pageId: z.uuid() });
export const pageQuerySchema = z.strictObject({
  fields: fieldsParam(
    [...PAGE_RESPONSE_FIELDS, "workspaceId", "links", "review"],
    PAGE_RESPONSE_FIELDS,
  ),
});
export const pageChangeSchema = z
  .strictObject({
    version: versionField,
    title: titleField.optional(),
    labels: labelsField.meta({
      description:
        "All labels of the page, replacing the previous ones. Added ones must be active.",
    }),
    type: typeField.meta({
      deprecated: true,
      description: `Use labels. An active page type of the workspace. Its label takes the place of the one that was the type of the page, all others stay. ${IGNORED_TYPE}`,
    }),
    customFields: customFieldsChangeSchema.meta({
      description:
        "New values by fieldId, null empties a field. Fields that are not named stay as they are. GET /api/v1/pages/{pageId}/fields tells which ones there are. A value that is not changed can stay, even if its option became inactive, its field was archived or belongs to a project that the page has left.",
    }),
  })
  .refine(
    ({ title, labels, type, customFields }) =>
      title !== undefined ||
      labels !== undefined ||
      type !== undefined ||
      customFields !== undefined,
    "Send 'title', 'labels' or 'customFields'.",
  );

export const pageProtectionChangeSchema = z.strictObject({
  protection: z.enum(["none", "locked"]),
});
const pageProtectionSchema = z.object({
  protection: pageShape.protection,
  canChange: z.boolean().meta({
    description:
      "Whether the account may change title and content of the page now, with this token.",
  }),
  restriction: z
    .object({
      inheritedFrom: z
        .object({ id: z.uuid(), title: z.string() })
        .nullable()
        .meta({
          description:
            "The page above whose list counts here, null when the page has its own.",
        }),
      subpages: z.boolean().meta({
        description: "Whether it is for the pages below as well.",
      }),
      editors: z
        .array(
          z.object({
            kind: z.enum(["account", "group"]),
            id: z.uuid(),
            name: z.string(),
          }),
        )
        .nullable()
        .meta({
          description:
            "Who is on the list, as far as the account sees them among the members and groups of the place anyway. The list gives nobody the right to edit. null for a token that is restricted to some places.",
        }),
      hiddenEditors: z.int().nullable().meta({
        description: "How many are on the list besides, null like editors.",
      }),
    })
    .nullable()
    .meta({ description: "null while everybody with the right may edit." }),
});
const editorIds = (what: string) =>
  z
    .array(z.uuid())
    .max(PAGE_EDITORS_MAX)
    .default([])
    .meta({
      description: `The ${what} that may change the page from now on, among those who may edit in its place or through a share. Whoever is left out loses it, those the account only knows the number of stay.`,
    });
export const pageEditorsSchema = z.strictObject({
  accounts: editorIds("accounts"),
  groups: editorIds("groups"),
  subpages: z.boolean().default(false).meta({
    description:
      "Also for all pages below, those to come included. One with a list of its own keeps that.",
  }),
});

const noteSchema = z.object({
  code: z.string().meta({
    description:
      "Such as image_as_link, html_as_text, address_removed or unknown_directive.",
  }),
  line: z.int().meta({ description: "In the Markdown that was sent, from 1." }),
});
const notesShape = {
  notes: z.array(noteSchema).meta({
    description:
      "What the Markdown said and the page does not hold as it stands there.",
  }),
  omittedNotes: z
    .int()
    .meta({ description: "Number of notes beyond the first hundred." }),
};
export const pageCreatedSchema = pageSchema.extend(notesShape);

// Not the one of the files contract, which imports this module.
export const pageFromFileParamsSchema = z.object({ fileId: z.uuid() });
export const pageFromFileSchema = z.strictObject({
  ...newLabelsShape,
  parentId: z.uuid().nullable().optional().meta({
    description:
      "Makes it a subpage of this page of the place of the file. It stands at the end of its level.",
  }),
});

/** Unknown values are answered like an unknown page, so they tell nothing about other pages. */
function sectionParam() {
  return z.string().max(100).optional().meta({
    description:
      "Only this section: the ID of its heading from the outline, or 'start' for what stands before the first heading that is not inside of another block. A section is a heading with what follows it among the same blocks up to the next heading of the same or a higher level.",
  });
}

export const pageContentQuerySchema = z.strictObject({
  format: z.enum(["markdown", "html", "json"]).default("markdown").meta({
    description:
      "markdown as it can be sent back, html to be shown, json with the blocks and their IDs.",
  }),
  section: sectionParam(),
});
const lossSchema = z.strictObject({
  id: z.string().max(100).nullable().meta({
    description: "ID of the block, null for an unknown block without one.",
  }),
  kind: z.enum(LOSS_KINDS),
});
const MAX_LOSSES = 2 * MAX_BLOCKS;
export const pageContentWriteQuerySchema = z.strictObject({
  section: sectionParam(),
  allow_loss: z
    .string()
    .transform((list) =>
      list.split(",").map((entry) => {
        const [id, kind] = entry.split(":");
        return { id: id || null, kind };
      }),
    )
    .pipe(z.array(lossSchema).max(MAX_LOSSES))
    .optional()
    .meta({
      description:
        "For a Markdown body: what may get lost, as 'id:kind' from the losses of a refusal, comma separated.",
    }),
});
const revisionField = z.int().min(0).max(999_999_999).optional().meta({
  description:
    "The revision this change is based on. Required here or in If-Match.",
});
export const pageContentSchema = z.strictObject({
  revision: revisionField,
  content: contentField,
  allow_loss: z.array(lossSchema).max(MAX_LOSSES).optional().meta({
    description: "What may get lost, from the losses of a refusal.",
  }),
});
export const pageContentInsertQuerySchema = z.strictObject({
  position: z.string().min(1).max(100).meta({
    description:
      "'start' or 'end' of the page, otherwise the ID of the block to insert after. Not a list item, table row or column.",
  }),
});
export const pageContentInsertSchema = pageContentSchema.omit({
  allow_loss: true,
});

export const pageFieldSchema = z.object({
  id: z.uuid().meta({ description: "The key in customFields." }),
  name: z.string(),
  description: z.string(),
  type: z.enum(FIELD_TYPES),
  archived: z.boolean(),
  selectable: z.boolean().meta({
    description:
      "Whether the page can get a new value. If not, it has one that can stay or be emptied: the field is archived or belongs to a project the page has left.",
  }),
  options: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        color: z.string(),
        active: z.boolean().meta({
          description: "An inactive one can stay, but not be chosen anew.",
        }),
      }),
    )
    .nullable()
    .meta({ description: "In their order. null for a type without options." }),
});
export const PAGE_FIELD_FIELDS = Object.keys(pageFieldSchema.shape);
export const pageFieldListQuerySchema = listQuery(
  PAGE_FIELD_FIELDS,
  PAGE_FIELD_FIELDS,
);

export const PAGE_OUTLINE_FIELDS = ["id", "level", "text"] as const;
export const pageOutlineQuerySchema = listQuery(
  PAGE_OUTLINE_FIELDS,
  PAGE_OUTLINE_FIELDS,
);
export const pageOutlineSchema = z.object({
  data: z.array(
    z
      .object({
        id: z.string().meta({ description: "The address of the section." }),
        level: z.int().meta({ description: "1 to 6." }),
        text: z.string(),
      })
      .partial(),
  ),
  nextCursor: z.string().nullable(),
});

const writtenShape = {
  revision: z.int().meta({ description: "The current revision." }),
  blocks: z
    .array(
      z.object({
        id: z.string().nullable(),
        type: z.string(),
        change: z.enum(["added", "changed", "moved", "converted", "removed"]),
      }),
    )
    .meta({ description: "What this change did, block by block." }),
  merged: z.array(z.string()).meta({
    description:
      "IDs of the blocks that others changed too since the revision this change is based on. They hold both changes.",
  }),
};
export const pageContentWrittenSchema = z.object({
  ...writtenShape,
  ...notesShape,
});

const versionFieldsSchema = customFieldsSchema.meta({
  description:
    "Values of the custom fields by fieldId as they were then. The field may have another type by now, or be one that the account does not see.",
});
const pageVersionShape = {
  number: z.int().meta({
    description:
      "Rises with every version of the page and may leave numbers out. Not the version needed to change the page.",
  }),
  title: z.string(),
  labels: pageShape.labels,
  type: pageShape.type,
  customFields: versionFieldsSchema,
  reason: z.enum(VERSION_REASONS).meta({
    description:
      "Why it was made. automatic: the page rested for five minutes, or its first unsaved change was 30 minutes ago. requested: somebody asked for it. before_agent: what others had changed when an agent was about to write. agent: what the agent has written. before_restore: what a restored version was about to replace. change: a change from when pages were Markdown text.",
  }),
  name: z.string().nullable().meta({
    description: "The name of a requested version, null for all others.",
  }),
  format: z.int().nullable().meta({
    description:
      "Version of the block format, null for one that holds Markdown text.",
  }),
  revision: z.int().nullable().meta({
    description:
      "The revision of the content it holds, null for one that holds Markdown text.",
  }),
  actors: z.array(actorSchema).meta({
    description:
      "Everybody who changed something since the version before. Empty when nothing had changed.",
  }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
};
export const pageVersionSchema = z.object(pageVersionShape);
export const hiddenVersionsSchema = z.boolean().meta({
  description:
    "Whether some of the history is hidden, because it is from another place and the account may not see it there. It tells neither who nor when nor how much.",
});
export const PAGE_VERSION_CORE_FIELDS = [
  "number",
  "title",
  "reason",
  "name",
  "actors",
  "createdAt",
] as const;
export const pageVersionListQuerySchema = listQuery(
  Object.keys(pageVersionShape),
  PAGE_VERSION_CORE_FIELDS,
).extend({ order: entryOrder });
export const pageVersionParamsSchema = pageParamsSchema.extend({
  number: versionNumber,
});
export const pageVersionContentQuerySchema = pageContentQuerySchema.omit({
  section: true,
});
export const pageVersionCreationSchema = z.strictObject({
  name: z.string().meta({
    description: `1 to ${PAGE_TITLE_MAX_LENGTH} characters after trimming, in one line.`,
  }),
});

export const pageVersionCompareQuerySchema = z.strictObject({
  from: versionNumber.meta({ description: "Number of the old side." }),
  to: versionNumber.meta({ description: "Number of the new side." }),
  unchanged: z.enum(["true", "false"]).default("false").meta({
    description: "true adds the HTML of the blocks that are the same.",
  }),
});
const comparedVersion = z.object({
  number: z.int(),
  title: z.string(),
  labels: pageShape.labels,
  type: pageShape.type,
  customFields: versionFieldsSchema,
});
const comparedHtml = z.string().nullable();
export const pageComparisonSchema = z.object({
  from: comparedVersion,
  to: comparedVersion,
  title: z
    .array(
      z.object({
        change: z.enum(["same", "added", "removed"]),
        text: z.string(),
      }),
    )
    .nullable()
    .meta({ description: "The words of both titles, null for the same one." }),
  rows: z
    .array(
      z.union([
        z.object({
          change: z.literal("unchanged"),
          count: z.int().meta({ description: "Number of blocks in a row." }),
          html: comparedHtml.meta({
            description: "Only with unchanged=true, otherwise null.",
          }),
        }),
        z.object({
          change: z.enum(["added", "removed", "moved", "changed"]),
          id: z.string().nullable(),
          type: z.string(),
          before: comparedHtml.meta({
            description:
              "The block in the old version, with removed words in <del>.",
          }),
          after: comparedHtml.meta({
            description:
              "The block in the new version, with new words in <ins>.",
          }),
          blocks: z
            .array(
              z.object({
                id: z.string().nullable(),
                type: z.string(),
                change: z.array(
                  z.enum(["added", "removed", "moved", "changed"]),
                ),
                differs: z.array(z.enum(BLOCK_DIFFERENCES)).meta({
                  description:
                    "What changed in the block itself. format: marks on the same words. content: cells of a row, or the inside of an unknown block.",
                }),
                attributes: z.array(z.string()).meta({
                  description: "Names of the attributes that differ.",
                }),
              }),
            )
            .meta({
              description:
                "What happened to this block and those inside of it.",
            }),
        }),
      ]),
    )
    .meta({
      description:
        "The blocks of the top level in reading order. All 'before' in a row are the old version and all 'after' the new one, so a moved block has two rows. In the HTML the attribute data-change names what happened to a block, and formatted words whose marks changed.",
    }),
  omitted: z.int().meta({
    description:
      "Rows whose HTML is left out because the answer would be too large. Read the versions for them.",
  }),
});
export const pageVersionRestorationSchema = z.strictObject({
  revision: revisionField,
});
export const pageVersionRestoredSchema = z.object({
  ...writtenShape,
  version: pageShape.version,
  title: z.string(),
  labels: pageShape.labels,
  type: pageShape.type,
  customFields: pageShape.customFields,
});

export const pagePositionSchema = z.strictObject({
  version: versionField,
  parentId: z.uuid().nullable().meta({
    description:
      "The page of the same place it shall be a subpage of, null for the top level.",
  }),
  after: z.uuid().nullable().optional().meta({
    description:
      "The page of that level it shall stand behind, null for the front. Without it the page goes to the end of a new level and stays where it is in its own.",
  }),
});

export const targetShape = {
  projectId: z.uuid().optional().meta({ description: "The target project." }),
  teamspaceId: z
    .uuid()
    .optional()
    .meta({ description: "The target teamspace." }),
  personalId: z
    .uuid()
    .optional()
    .meta({ description: "The target personal area." }),
};
type Targets = {
  projectId?: string;
  teamspaceId?: string;
  personalId?: string;
  /** Only takes files. */
  baseId?: string;
};
export const countTargets = ({
  projectId,
  teamspaceId,
  personalId,
  baseId,
}: Targets) =>
  [projectId, teamspaceId, personalId, baseId].filter((id) => id !== undefined)
    .length;
export const oneTarget = (targets: Targets) => countTargets(targets) === 1;
export const ONE_TARGET =
  "Send one of 'projectId', 'teamspaceId' and 'personalId'.";
const readerSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: z.string().meta({
    description:
      "Role in the place, or in the workspace for an owner without one there.",
  }),
  external: z.boolean().meta({ description: "A guest of the workspace." }),
});
export const copyLeftField = z.boolean().optional().meta({
  description:
    "Copies the files that would stay for the target and lets what moves show the copies: as new files with their current released version. false without it.",
});
export const pagePlaceSchema = z
  .strictObject({
    version: versionField,
    copyLeft: copyLeftField,
    ...targetShape,
  })
  .refine(oneTarget, ONE_TARGET);
export const pagePlacePreviewQuerySchema = z
  .strictObject(targetShape)
  .refine(oneTarget, ONE_TARGET);
const pageFilesShape = {
  taken: z.int().meta({
    description: "How many move along, because nothing else uses them.",
  }),
  left: z.array(z.object({ id: z.uuid(), name: z.string() })).meta({
    description:
      "Those that stay, because another page or board, also one in the trash, a task or an import still uses them. A page or board in a personal area that the account does not see does not count.",
  }),
  leftHidden: z.int().meta({
    description: "How many more stay that the account does not see.",
  }),
};
const PAGE_FILES =
  "The files that the pages show and that lie in the place they leave. Empty when they stay there.";
export const movedPageSchema = pageSchema.extend({
  files: z
    .object({
      ...pageFilesShape,
      copied: z.int().meta({
        description:
          "How many of those that stay were copied for the target, only with copyLeft.",
      }),
    })
    .meta({ description: PAGE_FILES }),
});
export const pagePlacePreviewSchema = z.object({
  pages: z
    .int()
    .meta({ description: "Number of pages that move, subpages included." }),
  newReaders: z.array(readerSchema).meta({
    description:
      "Who does not see the current place and would see the pages in the target.",
  }),
  losingReaders: z.array(readerSchema).meta({
    description:
      "Who sees the current place and would not see the pages in the target.",
  }),
  newHistoryReaders: z.array(readerSchema).meta({
    description:
      "Who sees the history and the earlier versions of the pages for the first time then, as they go along. Empty when nobody does, also because the account may not see them itself where the pages are now: then they stay hidden from whoever may not see them there.",
  }),
  files: z
    .object({
      ...pageFilesShape,
      copyable: z.int().meta({
        description:
          "How many of those that stay copyLeft would copy. One without a released version is not copied.",
      }),
      isTooMuchToCopy: z.boolean().meta({
        description: "Whether that is more than one call copies.",
      }),
    })
    .meta({ description: PAGE_FILES }),
  endingShares: z
    .object({
      total: z.int(),
      shares: z
        .array(
          z.object({
            page: z.object({ id: z.uuid(), title: z.string() }).meta({
              description:
                "The shared page. One above the pages that move ends its share only for them.",
            }),
            kind: z.enum(["account", "group", "invitation"]),
            id: z.uuid().nullable().meta({
              description: "Of the account or group, null for an invitation.",
            }),
            name: z.string().nullable().meta({
              description:
                "The address for an invitation. null for a group that the account does not see.",
            }),
            role: z.string().meta({ description: "Name of the role." }),
            subpages: z.boolean().meta({
              description: "Whether it is for everything below the page too.",
            }),
          }),
        )
        .meta({
          description:
            "All of them for a signed-in person who manages the current place. Empty for a token and for everybody else, who only learn the number.",
        }),
    })
    .meta({
      description:
        "The shares of single pages that end, because none goes along to another place.",
    }),
  publicChange: z
    .object({
      ending: z.int().meta({
        description:
          "Public links of pages that move. They end for good. Never the links themselves.",
      }),
      hidden: z.boolean().meta({
        description:
          "Whether a public link that stays shows the pages now and does not afterwards.",
      }),
      opened: z.boolean().meta({
        description:
          "Whether everybody can read the pages in the target, without an account.",
      }),
    })
    .meta({ description: "What changes for public links." }),
  unselectableFields: z
    .array(z.object({ id: z.uuid(), name: z.string() }))
    .meta({
      description:
        "Custom fields of the project they leave. The pages keep their values, and whoever sees a page still reads them, but nobody can choose a new one there.",
    }),
});

export const trashedPageShape = {
  id: z.uuid(),
  title: z.string(),
  labels: pageShape.labels,
  type: pageShape.type,
  customFields: pageShape.customFields,
  deletedAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC. null unless the account may see the history in the place.",
  }),
  deletedOn: z
    .string()
    .meta({ description: "Date of the deletion in UTC, YYYY-MM-DD." }),
  deletedBy: actorSchema.nullable().meta({
    description: "null like deletedAt.",
  }),
  restorableUntil: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC. After that the page is deleted for good. Where deletedAt is null, only the day, at 00:00 UTC. null when the workspace keeps its trash without an end.",
  }),
  deletedWith: z.uuid().nullable().meta({
    description:
      "The page whose deletion took this one along. Restoring that one brings back both. null when this one was deleted itself, and when the other one is not in the trash any more.",
  }),
  version: pageShape.version,
};
const PAGE_TRASH_FIELDS = Object.keys(trashedPageShape);
export const pageTrashListQuerySchema = listQuery(
  PAGE_TRASH_FIELDS,
  PAGE_TRASH_FIELDS,
);
export const PAGE_TRASH_RESPONSE_FIELDS = PAGE_TRASH_FIELDS;
export const pageTrashCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});
const subpagesField = z
  .int()
  .meta({ description: "Number of subpages at any depth that go along." });
export const pageDeletedSchema = z.object({
  ...trashedPageShape,
  subpages: subpagesField,
});
export const pageDeletionPreviewSchema = z.object({
  subpages: subpagesField,
  restorableUntil: trashedPageShape.restorableUntil,
});
export const pageRestorationSchema = z
  .strictObject({
    version: versionField,
    copyLeft: copyLeftField,
    ...targetShape,
  })
  .refine((targets) => countTargets(targets) <= 1, ONE_TARGET);

export const teamspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z
    .string()
    .meta({ description: "Plain text, empty without one." }),
  archived: z.boolean(),
  responsibleGroup: responsibleGroupSchema,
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
  ...responsibleGroupFilter,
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
  responsibleGroup: z
    .strictObject({
      id: z.uuid().meta({
        description: "A group of the workspace that the account belongs to.",
      }),
      roleId: z.uuid().meta({
        description: "The role all members of the group get in the teamspace.",
      }),
    })
    .optional()
    .meta({
      description:
        "The group responsible for the teamspace, whose leads manage it. Needs a session, a token answers 403 token_not_allowed.",
    }),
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
    responsibleGroupId: responsibleGroupIdField.optional(),
  })
  .refine(
    ({ name, description, archived, responsibleGroupId }) =>
      name !== undefined ||
      description !== undefined ||
      archived !== undefined ||
      responsibleGroupId !== undefined,
    "Send 'name', 'description', 'archived' or 'responsibleGroupId'.",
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
    description: "The strongest role, own, through a group or as its lead.",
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
        leads: z.boolean().meta({
          description:
            "Whether the account leads the group and the group is responsible for the teamspace, so the account manages it.",
        }),
      }),
    )
    .meta({
      description:
        "The groups through which the account has a role here, by name.",
    }),
  external: z
    .boolean()
    .meta({ description: "Whether the account is a guest of the workspace." }),
  agent: z.boolean().meta({
    description:
      "Whether it is no person but an agent of the workspace. Its role is changed with a session only.",
  }),
});
const TEAMSPACE_MEMBER_FIELDS = Object.keys(teamspaceMemberSchema.shape);
export const TEAMSPACE_MEMBER_CORE_FIELDS = ["id", "name", "role"] as const;
export const teamspaceMemberListQuerySchema = listQuery(
  TEAMSPACE_MEMBER_FIELDS,
  TEAMSPACE_MEMBER_CORE_FIELDS,
).extend({ q: placeMemberSearch });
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

export const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});
const TEAMSPACES = "/api/v1/workspaces/{workspaceId}/teamspaces";
const TEAMSPACE = "/api/v1/teamspaces/{teamspaceId}";
const TEAMSPACE_MEMBERS = `${TEAMSPACE}/members`;
const TEAMSPACE_MEMBER = `${TEAMSPACE_MEMBERS}/{accountId}`;
const BY_A_PERSON =
  "Needs the permission to manage the teamspace and a session, a token answers 403 token_not_allowed.";

const PROJECT_PAGES = "/api/v1/projects/{projectId}/pages";
const TEAMSPACE_PAGES = `${TEAMSPACE}/pages`;
const PAGE = "/api/v1/pages/{pageId}";
const PAGE_CONTENT = `${PAGE}/content`;
const PAGE_VERSIONS = `${PAGE}/versions`;
const PAGE_PLACE = `${PAGE}/place`;
const PAGE_PROTECTION = `${PAGE}/protection`;
const BY_A_MANAGER =
  "Needs the permission to manage the place of the page and a session, a token answers 403 token_not_allowed.";
const NOT_RESTRICTED = `403 page_restricted while only others may change it, see GET ${PAGE_PROTECTION}.`;
/** Of every change that a protected page refuses. */
export const NOT_LOCKED = `${NOT_RESTRICTED} 409 page_locked while the page is locked, see PUT ${PAGE_PROTECTION}.`;
const TREE_NOT_RESTRICTED =
  "403 page_restricted, and nothing is changed, while only others may change the page or one below it.";
/** Of every way to another place. */
export const RESTRICTED_LEAVES =
  "A page that is restricted, by itself or by one above, leaves its place only through an account that may change it and manages that place, otherwise 403 page_restricted.";
/** The same for everything that lies in a place. */
export const LEAVES_AREA =
  "Into a personal area, or a project or base in one, and out of it something goes only through an account that manages the place it lies in, otherwise 403 copy_only. Everybody else copies it.";
/** Of the pages below a parent. */
const BELOW_NOT_RESTRICTED =
  "403 page_restricted for a parent below which only others may add pages.";
const VERSION_RIGHTS = "Needs the permission to see the history in its place.";
const TRASH_RULE = "Needs the permission to edit in the place.";
export function pageTrash(
  place: "project" | "teamspace" | "personal area",
  path: string,
  params: z.ZodObject,
): Endpoint {
  return {
    method: "GET",
    path,
    summary: `The deleted pages of a ${place}`,
    description: `${TRASH_RULE} The last deleted page comes first. The workspace sets how long a page stays, 30 days unless changed.`,
    params,
    query: pageTrashListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(trashedPageShape).partial()),
        nextCursor,
      }),
    },
  };
}
const PLACE_MOVE = `Needs the permission to edit in both places. A target the account does not see, or one of another workspace, answers 404 like none at all. 409 for an archived target and for more than ${PAGE_MOVE_MAX_PAGES} pages at once. Files that nothing else uses move along with all versions and keep their ids, all others stay, and whoever sees only the target does not see those. copyLeft copies them, up to ${COPY_MAX_FILES} files with ${COPY_MAX_BYTES} bytes together on ${COPY_MAX_PAGES} pages, otherwise 409, and 409 page_locked when one of these is locked. A locked page moves all the same and stays locked. ${TREE_NOT_RESTRICTED} ${RESTRICTED_LEAVES} ${LEAVES_AREA} Restrictions move along with their lists. 503 when there is no time to read the pages, or when the storage fails, and then nothing has changed. If the account may not see the history in the old place, history and versions from before the move stay hidden, wherever the pages go, from everybody who may not see them in the old place.`;

/** The list and the creation, the same for each kind of place. */
export function placePages(
  place: "project" | "teamspace" | "personal area",
  path: string,
  params: z.ZodObject,
  post: NonNullable<Endpoint["batch"]>,
): Endpoint[] {
  return [
    {
      method: "GET",
      path,
      summary: `One level of the pages of a ${place}`,
      description: `The top pages of the ${place}, or with parent the subpages of a page, in their order and without their content. For everybody who may see the ${place}, paged with limit and cursor.`,
      params,
      query: pageListQuerySchema,
      responses: {
        200: z.object({
          data: z.array(listedPageSchema.partial()),
          nextCursor,
        }),
      },
    },
    {
      method: "POST",
      path,
      summary: `Create a page in a ${place}`,
      description: `Needs the permission to edit in the ${place}. An archived one takes no page and answers 409. ${BELOW_NOT_RESTRICTED} The content is Markdown and may only point to objects the account sees. Returns the page without its content.`,
      params,
      body: pageCreationSchema,
      responses: { 201: pageCreatedSchema },
      errors: [409, 413, 503],
      batch: post,
    },
  ];
}

export const projektwissenEndpoints: Endpoint[] = [
  {
    method: "POST",
    path: "/api/v1/files/{fileId}/page",
    summary: "Create a page from a Markdown file",
    description: `Needs the permission to edit in the place of the file, where the page lies, so a file of a base answers 400. Takes the current version of a file that ends in .md or .markdown, is valid UTF-8 and has at most ${CONTENT_MAX_BYTES} bytes, otherwise 400 or 413; a blocked one answers 403 file_blocked. The title comes from the front matter, else from the first heading, which the content then lacks, else from the file name. The file stays as it is, and later changes of one do not reach the other. Returns the page without its content, with notes on what it does not hold as the file says it.`,
    params: pageFromFileParamsSchema,
    body: pageFromFileSchema,
    responses: { 201: pageCreatedSchema },
    errors: [409, 413, 422, 503],
  },
  {
    method: "GET",
    path: "/api/v1/pages/{pageId}/export",
    right: "export",
    summary: "Download a page as a Markdown file",
    description:
      "Needs project.view in the place of the page. Title, type, labels, id and the values of the custom fields as front matter, then the current content.",
    params: pageParamsSchema,
    limit: "exports",
    responses: { 200: "binary" },
    errors: [503],
  },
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
      "Needs the permission to create teamspaces in the workspace. The account becomes its manager, and with responsibleGroup that group gets its role.",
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
      "Renames, describes, archives, brings back or sets the responsible group. Needs the permission to manage the teamspace. Without the former responsible group somebody who may manage it has to remain, otherwise 409. Returns it with its new version.",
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
  ...placePages(
    "project",
    PROJECT_PAGES,
    projectParamsSchema,
    async () =>
      (await import("@/app/api/v1/projects/[projectId]/pages/route")).POST,
  ),
  ...placePages(
    "teamspace",
    TEAMSPACE_PAGES,
    teamspaceParamsSchema,
    async () =>
      (await import("@/app/api/v1/teamspaces/[teamspaceId]/pages/route")).POST,
  ),
  {
    method: "GET",
    path: PAGE,
    summary: "One page",
    description:
      "For everybody who may see its place, without the content. Without fields all of them.",
    params: pageParamsSchema,
    query: pageQuerySchema,
    responses: {
      200: pageSchema
        .extend({
          workspaceId: z.uuid().meta({ description: "Only with fields." }),
          links: linksFieldSchema,
          review: pageReviewSchema.nullable().meta({
            description:
              "When it is to be checked again, null while nobody is to. Only when it is named in fields.",
          }),
        })
        .partial(),
    },
  },
  {
    method: "PATCH",
    path: PAGE,
    summary: "Change title, labels or custom fields of a page",
    description: `Needs the permission to edit in its place. What is not sent stays. A label that became inactive can stay, but not be chosen anew, and so can the value of a custom field. Every change adds a version, sending what is already there adds none. With a token the step is also saved among the versions of the page, at once or when the page rests. ${NOT_LOCKED}`,
    params: pageParamsSchema,
    body: pageChangeSchema,
    responses: { 200: pageSchema },
    versioned: true,
    batch: async () =>
      (await import("@/app/api/v1/pages/[pageId]/route")).PATCH,
  },
  {
    method: "GET",
    path: `${PAGE}/fields`,
    summary: "The custom fields a page can have",
    description:
      "Those of the workspace and, in a project, the ones of that project, for everybody who may see the page. Also those that it only has a value of: archived ones and those of a project it has left. Sorted by name, paged with limit and cursor.",
    params: pageParamsSchema,
    query: pageFieldListQuerySchema,
    responses: {
      200: z.object({ data: z.array(pageFieldSchema.partial()), nextCursor }),
    },
  },
  {
    method: "GET",
    path: PAGE_PROTECTION,
    summary: "How a page is protected",
    description:
      "Whether the account may change the page and who may, for everybody who may see its place.",
    params: pageParamsSchema,
    responses: { 200: pageProtectionSchema },
  },
  {
    method: "PUT",
    path: `${PAGE}/editors`,
    summary: "Restrict a page to certain people",
    description: `Only these accounts and groups change the page from now on: title, labels, values of custom fields, content, symbol, place, deletion and earlier versions. All others go on to read it, also whoever manages the place. The list gives nobody the right to edit. An empty one leaves the page to nobody. Sending it again replaces the list. ${BY_A_MANAGER} It is not necessary to be on the list. ${RESTRICTED_LEAVES} 400 when one of them is unknown, hidden or may not edit. Ends a lock. Returns the page without its content.`,
    params: pageParamsSchema,
    body: pageEditorsSchema,
    responses: { 200: pageSchema },
  },
  {
    method: "DELETE",
    path: `${PAGE}/editors`,
    summary: "End the restriction of a page",
    description: `Everybody who may edit in the place changes the page again, unless a page above is restricted with its subpages. The list is gone, and a lock with it. ${BY_A_MANAGER} Returns the page without its content.`,
    params: pageParamsSchema,
    responses: { 200: pageSchema },
  },
  {
    method: "PUT",
    path: PAGE_PROTECTION,
    summary: "Lock or unlock a page",
    description:
      "Guards a finished page against changes by mistake, also of the account that locks it. Not a right: needs the permission to edit in its place, and whoever has that also unlocks it. A share is not enough. Subpages are not locked with it. Reading, comments, links, sharing, moving and deleting go on, and so does what boards, bases and tasks shown on the page allow. Needs no version and adds none, and sending what is already set changes nothing. 403 page_restricted while only others may change the page. Also for those on its own list, except to end a lock that it has besides. Returns the page without its content.",
    params: pageParamsSchema,
    body: pageProtectionChangeSchema,
    responses: { 200: pageSchema },
    batch: async () =>
      (await import("@/app/api/v1/pages/[pageId]/protection/route")).PUT,
  },
  ...pageReviewEndpoints(PAGE, pageParamsSchema, NOT_LOCKED),
  {
    method: "PUT",
    path: `${PAGE}/position`,
    summary: "Move a page inside its place",
    description: `Changes the parent, the position in the level or both, subpages come along. Needs the permission to edit in the place. It adds no version. 409 when the parent is the page itself or below it. ${TREE_NOT_RESTRICTED} ${BELOW_NOT_RESTRICTED} A page that leaves one whose restriction covers its subpages takes that along as its own, beside a lock, until it comes back below the same one. Returns the page without its content.`,
    params: pageParamsSchema,
    body: pagePositionSchema,
    responses: { 200: pageSchema },
    versioned: true,
    batch: async () =>
      (await import("@/app/api/v1/pages/[pageId]/position/route")).PUT,
  },
  {
    method: "GET",
    path: `${PAGE_PLACE}/preview`,
    summary: "What moving a page to another place would do",
    description: `How many pages move, who gets access to them and who loses it. Changes nothing and is refused like the move. ${PLACE_MOVE}`,
    params: pageParamsSchema,
    query: pagePlacePreviewQuerySchema,
    responses: { 200: pagePlacePreviewSchema },
    errors: [409, 503],
  },
  {
    method: "PUT",
    path: PAGE_PLACE,
    summary: "Move a page to another place",
    description: `Moves it with all subpages and versions to the end of the top pages of a project, a teamspace or a personal area of the same workspace, all or nothing. ${PLACE_MOVE} It adds no version. In its own place nothing changes. Returns the page without its content.`,
    params: pageParamsSchema,
    body: pagePlaceSchema,
    responses: { 200: movedPageSchema },
    errors: [503, 507],
    versioned: true,
    batch: async () =>
      (await import("@/app/api/v1/pages/[pageId]/place/route")).PUT,
  },
  {
    method: "DELETE",
    path: PAGE,
    right: "delete",
    summary: "Move a page to the trash",
    description: `Deletes the page with all its subpages. ${TRASH_RULE} Needs the version in If-Match. Until restorableUntil they can be restored, meanwhile only the trash of the place shows them. 409 for more than ${PAGE_MOVE_MAX_PAGES} pages at once. ${TREE_NOT_RESTRICTED}`,
    params: pageParamsSchema,
    responses: { 200: pageDeletedSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${PAGE}/deletion-preview`,
    summary: "What deleting a page would take along",
    description: "Refused like the deletion, changes nothing.",
    params: pageParamsSchema,
    responses: { 200: pageDeletionPreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${PAGE}/restore`,
    summary: "Restore a page from the trash",
    description: `Brings the page back with its content and versions, and with it the subpages that were deleted together with it. What had been deleted before stays in the trash. Without projectId, teamspaceId and personalId it returns where it was; a page whose parent is still in the trash stands at the top until that one is restored. That way it is open to everybody who may edit in the place, and a restriction stays. With another place: ${PLACE_MOVE} 404 for a page that is not in the trash of a place the account may edit in.`,
    params: pageParamsSchema,
    body: pageRestorationSchema,
    responses: { 200: movedPageSchema },
    errors: [503, 507],
    versioned: true,
  },
  {
    method: "GET",
    path: `${PAGE}/restore/preview`,
    summary: "What restoring a page in a place would do",
    description: `How many pages come back, who gets access to them and who loses it. Changes nothing and is refused like the restoration. ${PLACE_MOVE}`,
    params: pageParamsSchema,
    query: pagePlacePreviewQuerySchema,
    responses: { 200: pagePlacePreviewSchema },
    errors: [409, 503],
  },
  pageTrash(
    "project",
    "/api/v1/projects/{projectId}/trash/pages",
    projectParamsSchema,
  ),
  pageTrash("teamspace", `${TEAMSPACE}/trash/pages`, teamspaceParamsSchema),
  {
    method: "GET",
    path: PAGE_CONTENT,
    summary: "The content of a page",
    description:
      "The whole content without the title, as Markdown unless format says otherwise. The ETag header holds the revision and passes as If-Match of a PUT. Objects it points to show their title only if the account may see them, otherwise 'Keine Berechtigung', or 'Gelöscht' once they are gone for good. With section only that section, in the same formats, 404 if the page has none with this ID. For everybody who may see the place.",
    params: pageParamsSchema,
    query: pageContentQuerySchema,
    responses: { 200: "page" },
    errors: [503],
  },
  {
    method: "GET",
    path: `${PAGE}/outline`,
    summary: "The headings of a page",
    description:
      "In the order of the page, those inside of other blocks included. Each ID addresses its section at the content of the page, two headings with the same text have different ones. The ETag header holds the revision. For everybody who may see the place.",
    params: pageParamsSchema,
    query: pageOutlineQuerySchema,
    responses: { 200: pageOutlineSchema },
    errors: [503],
  },
  {
    method: "PUT",
    path: PAGE_CONTENT,
    summary: "Replace the content of a page",
    description: `Needs the permission to edit in its place. Read it as Markdown, change that and send the whole back as ${MARKDOWN_MEDIA_TYPE} with If-Match, or as JSON with content and revision. Blocks whose Markdown stays the same keep everything. The revision may be an older one for 24 hours after it was replaced, then 409 revision_expired: changes that others made since are joined with this one, and merged names the blocks both changed. 409 block_conflict changes nothing, because this change would remove, move or convert a block that others changed. 409 content_would_be_lost changes nothing and names in losses what Markdown shows only as a directive and what is missing now: send it again with what may go in allow_loss. New references may only point to objects the account sees. ::board{board="<id>"} on a line of its own shows a board of any place, and only to readers who may see that board. ::base{base="<id>"} does the same with the first table of a base, never with its entries in the content, and view="<id>" with a shared view of it or one made for this page: ::base{base="<id>" view="<id>"}. A view that is not available to the reader shows the first table instead. ::form{base="<id>" form="<id>"} shows a form that was made for this page, and ::button[<label>]{base="<id>" field="<id>" entry="<id>"} a button that starts the rule of a field of type button for that entry, both only for readers who may see the base and with effect only for those who may edit in it. ::app{app="<id>" start="<id>"} shows a published app of this workspace that the account may open, and start names the page of the app that comes first, else its first one. Whoever may not open the app is not shown it there either. 413 page_too_large for more than ${MAX_BLOCKS} blocks. A change adds a revision and leaves the version of the page, sending what is already there adds none. With a token the result is also saved among the versions of the page. The answer holds IDs, never content. With section all of this holds for that section only, the rest of the page stays as it is, and a heading in front of the new content keeps the ID of the section. ${NOT_LOCKED}`,
    params: pageParamsSchema,
    query: pageContentWriteQuerySchema,
    body: pageContentSchema,
    markdownBody: true,
    responses: { 200: pageContentWrittenSchema },
    versioned: "revision",
    errors: [413, 503],
  },
  {
    method: "GET",
    path: PAGE_VERSIONS,
    summary: "The saved versions of a page",
    description: `What the page was, with who changed it. A version is saved when the page rests, at the latest 30 minutes after its first unsaved change, on request, before and after an agent changes it, and before a version is restored. ${VERSION_RIGHTS} Versions that stay with the history of another place are left out, and then hiddenVersions is true.`,
    params: pageParamsSchema,
    query: pageVersionListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(pageVersionSchema.partial()),
        nextCursor,
        hiddenVersions: hiddenVersionsSchema,
      }),
    },
  },
  {
    method: "POST",
    path: PAGE_VERSIONS,
    summary: "Save a version of a page",
    description: `Saves the current title, labels, values of custom fields and content under a name, also when nothing changed since the last version. ${VERSION_RIGHTS} Also needs the one to edit. Changes neither version nor revision of the page.`,
    params: pageParamsSchema,
    body: pageVersionCreationSchema,
    responses: { 201: pageVersionSchema },
    errors: [503],
  },
  {
    method: "GET",
    path: `${PAGE_VERSIONS}/{number}/content`,
    summary: "The content of a version of a page",
    description: `As Markdown unless format says otherwise. Objects it points to show their current title, and only if the account may see them. ${VERSION_RIGHTS}`,
    params: pageVersionParamsSchema,
    query: pageVersionContentQuerySchema,
    responses: { 200: "page" },
    errors: [503],
  },
  {
    method: "GET",
    path: `${PAGE_VERSIONS}/compare`,
    summary: "What differs between two versions of a page",
    description: `Block by block: new, removed, moved and changed ones, texts word by word. Marks, attributes, title, labels and values of custom fields count as well. Blocks are the same if they have the same ID. Those of a version that holds Markdown text are found by their content. Objects show their current title, and only if the account may see them. ${VERSION_RIGHTS}`,
    params: pageParamsSchema,
    query: pageVersionCompareQuerySchema,
    responses: { 200: pageComparisonSchema },
    errors: [503],
  },
  {
    method: "POST",
    path: `${PAGE_VERSIONS}/{number}/restore`,
    summary: "Restore a version of a page",
    description: `Brings back content, title, labels and values of custom fields as a new change, and no version goes away. What it replaces is saved as a version first, unless it is one already. The answer to an older revision is that of PUT ${PAGE_CONTENT}: changes that others made since are joined or refused with 409 block_conflict. A label that is not active any more does not come back, unless the page still has it. If none of them can, the page keeps those it has. The same holds for the value of each custom field: one with an inactive option, an account that is gone, or of a field that is archived or cannot be chosen here. References to objects the account does not see come back as they were and read as not available. ${NOT_LOCKED} ${VERSION_RIGHTS} Also needs the one to edit. The answer holds IDs, never content.`,
    params: pageVersionParamsSchema,
    body: pageVersionRestorationSchema,
    responses: { 200: pageVersionRestoredSchema },
    versioned: "revision",
    errors: [413, 503],
  },
  {
    method: "POST",
    path: PAGE_CONTENT,
    summary: "Insert content into a page",
    description: `Needs the permission to edit in its place. Adds Markdown at position and leaves the rest as it is, sent as ${MARKDOWN_MEDIA_TYPE} with If-Match, or as JSON with content and revision. The revision may be an older one for 24 hours, then 409 revision_expired: changes made since are no conflict unless the block to insert after is gone, which is 409 block_conflict. New references may only point to objects the account sees. 413 page_too_large for more than ${MAX_BLOCKS} blocks. ${NOT_LOCKED} The answer holds IDs, never content.`,
    params: pageParamsSchema,
    query: pageContentInsertQuerySchema,
    body: pageContentInsertSchema,
    markdownBody: true,
    responses: { 200: pageContentWrittenSchema },
    versioned: "revision",
    errors: [413, 503],
  },
  {
    method: "POST",
    path: LINK_PREVIEWS,
    summary: "Request the preview of an external address",
    description:
      "Returns the stored preview of the address in the workspace and starts to fetch the page if there is none. Then the status is loading; read it by its id later. Only members of the workspace. New fetches are limited per token or account. While the instance admin has link previews turned off, nothing is fetched: an existing preview is returned, also with reload, and without one the answer is 403 link_previews_disabled.",
    params: workspaceParamsSchema,
    body: linkPreviewRequestSchema,
    responses: { 200: linkPreviewSchema },
  },
  {
    method: "GET",
    path: `${LINK_PREVIEWS}/{previewId}`,
    summary: "Read a link preview",
    description:
      "The stored preview; never fetches the page. 404 without one. Only members of the workspace.",
    params: linkPreviewParamsSchema,
    responses: { 200: linkPreviewSchema },
  },
  {
    method: "GET",
    path: `${LINK_PREVIEWS}/{previewId}/{asset}`,
    summary: "The picture or icon of a link preview",
    description: "The stored content. 404 without one.",
    params: linkPreviewAssetParamsSchema,
    responses: { 200: "binary" },
  },
];
