import { z } from "zod";
import {
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  COPY_MAX_PAGES,
} from "@/lib/pages/rules";
import {
  TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEMPLATE_KINDS,
  TEMPLATE_NAME_MAX_LENGTH,
} from "@/lib/templates/rules";
import { versionField, type Endpoint } from "../contract";
import { fieldsParam, listQuery } from "../query";
import {
  countTargets,
  nextCursor,
  ONE_TARGET,
  pageVersionContentQuerySchema,
  targetShape,
} from "./projektwissen";
import { workspaceParamsSchema } from "./zugriff";

const templateShape = {
  id: z.uuid(),
  workspaceId: z.uuid(),
  kind: z.enum(TEMPLATE_KINDS).meta({
    description:
      "page: a page, on demand with all pages below it. board: one board.",
  }),
  name: z.string(),
  description: z.string(),
  parts: z.int().meta({ description: "How many pages or boards it holds." }),
  files: z
    .int()
    .meta({ description: "How many files it holds, copies of their own." }),
  withSubpages: z.boolean().meta({
    description:
      "Whether it was saved with the pages below, which counts for saving it anew.",
  }),
  createdBy: z
    .object({
      id: z.uuid(),
      name: z.string(),
      workspaceAgent: z.literal(true).optional().meta({
        description: "An agent of the workspace, who is no person.",
      }),
    })
    .nullable()
    .meta({ description: "null when the account is gone." }),
  createdByAgent: z
    .boolean()
    .meta({ description: "Whether an API token saved it for the account." }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  savedAt: z.string().meta({
    description:
      "When its content was taken from the original, ISO 8601 in UTC.",
  }),
  version: z.int().meta({
    description:
      "Needed to change it. Raised by every change, also of the content.",
  }),
  mayChange: z.boolean().meta({
    description: "Whether the account may rename and delete it.",
  }),
  mayReplace: z.boolean().meta({
    description:
      "Whether it may also save it anew. false as well when the original is gone or lies where the account does not manage.",
  }),
};
export const templateSchema = z.object(templateShape);
export const TEMPLATE_FIELDS = Object.keys(templateShape);
export const TEMPLATE_CORE_FIELDS = [
  "id",
  "kind",
  "name",
  "description",
  "version",
] as const;
const partSchema = z.object({
  id: z.uuid().meta({
    description:
      "Only of this template. References in its pages name each other by it.",
  }),
  kind: z.enum(TEMPLATE_KINDS),
  parentId: z
    .uuid()
    .nullable()
    .meta({ description: "The page above it, null for the topmost one." }),
  title: z.string(),
});
const templateDetailsSchema = templateSchema.extend({
  outline: z.array(partSchema).meta({
    description: "What it holds, each page behind the one above it.",
  }),
});

export const templateListQuerySchema = listQuery(
  TEMPLATE_FIELDS,
  TEMPLATE_CORE_FIELDS,
).extend({
  kind: z.enum(TEMPLATE_KINDS).optional(),
  search: z.string().max(200).optional().meta({
    description: "Text in the name or the description, whatever its case.",
  }),
});
const DETAILS = Object.keys(templateDetailsSchema.shape);
export const templateQuerySchema = z.strictObject({
  fields: fieldsParam(DETAILS, DETAILS),
});
export const templateParamsSchema = z.object({ templateId: z.uuid() });
export const templatePartParamsSchema = z.object({
  templateId: z.uuid(),
  partId: z.uuid(),
});

const nameField = z.string().meta({
  description: `1 to ${TEMPLATE_NAME_MAX_LENGTH} characters after trimming, in one line. Several templates may have the same name.`,
});
const descriptionField = z.string().meta({
  description: `At most ${TEMPLATE_DESCRIPTION_MAX_LENGTH} characters in one line.`,
});
export const templateCreationSchema = z
  .strictObject({
    pageId: z
      .uuid()
      .optional()
      .meta({ description: "The page to save as a template." }),
    boardId: z
      .uuid()
      .optional()
      .meta({ description: "The board to save as a template." }),
    withSubpages: z.boolean().optional().meta({
      description: "Of a page: with all pages below it. true without it.",
    }),
    name: nameField,
    description: descriptionField.optional(),
  })
  .refine(
    ({ pageId, boardId }) => (pageId === undefined) !== (boardId === undefined),
    "Send either pageId or boardId.",
  );
export const templateChangeSchema = z
  .strictObject({
    version: versionField,
    name: nameField.optional(),
    description: descriptionField.optional(),
  })
  .refine(
    ({ name, description }) => name !== undefined || description !== undefined,
    "Send at least one of name and description.",
  );
export const templateReplacementSchema = z.strictObject({
  version: versionField,
});
export const templateUseSchema = z
  .strictObject({
    ...targetShape,
    parentId: z.uuid().optional().meta({
      description:
        "The page of the target below which the new ones go. At its top without it. Not for a board.",
    }),
    title: z.string().optional().meta({
      description:
        "Of the topmost page or the board, in place of the one of the template.",
    }),
    pageId: z.uuid().optional().meta({
      description:
        "Instead of a target: an existing page without content, which begins with the topmost page of the template.",
    }),
  })
  .refine(
    ({ pageId, parentId, title, ...targets }) =>
      pageId === undefined
        ? countTargets(targets) === 1
        : countTargets(targets) === 0 &&
          parentId === undefined &&
          title === undefined,
    `${ONE_TARGET} Or send pageId alone.`,
  );
const createdFromTemplateSchema = z.object({
  kind: z.enum(TEMPLATE_KINDS),
  id: z.uuid().meta({
    description: "The topmost page or the board. With pageId that page.",
  }),
  pages: z.int().meta({
    description: "How many pages have the content of the template now.",
  }),
  files: z.int().meta({ description: "How many files were copied." }),
});

const READERS =
  "For every member of the workspace who is no guest, for others there is no template. A token needs access to all projects and teamspaces of the workspace.";
const CHANGERS =
  "For whoever saved it, and for who may administer the settings of the workspace with two-factor authentication. A token needs the level manage for projects and for knowledge.";
const SAVERS =
  "Needs the permission to manage the place of the original, in a personal area only its owner has it. A token needs the level manage for projects and for knowledge.";
const HOLDS = `It holds title, labels, values of custom fields but people and dates, symbol, content and copies of the files, as far as the account sees them. Mentions, comments, versions, history, shares, protection and checks stay out. References between the pages lead to the new pages later, all others stay as they are and grant nothing, and one to something that the account does not see becomes a text without a name. 409 for more than ${COPY_MAX_PAGES} pages, and for more than ${COPY_MAX_FILES} files or ${COPY_MAX_BYTES} bytes together. Its files count to the storage of the workspace. 503 when there is no time to read the pages, when the storage fails or something changes meanwhile, and then nothing was saved.`;
const TEMPLATES = "/api/v1/workspaces/{workspaceId}/templates";
const TEMPLATE = "/api/v1/templates/{templateId}";

export const templatesEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: TEMPLATES,
    summary: "The templates of a workspace",
    description: `By name. ${READERS} A guest gets an empty list.`,
    params: workspaceParamsSchema,
    query: templateListQuerySchema,
    responses: {
      200: z.object({ data: z.array(templateSchema.partial()), nextCursor }),
    },
  },
  {
    method: "POST",
    path: TEMPLATES,
    summary: "Save a page or a board as a template",
    description: `Every member of the workspace but guests can see and use it from then on. ${SAVERS} ${HOLDS}`,
    params: workspaceParamsSchema,
    body: templateCreationSchema,
    responses: { 201: templateSchema },
    errors: [409, 503, 507],
  },
  {
    method: "GET",
    path: TEMPLATE,
    summary: "One template",
    description: `With an outline of what it holds. Without fields all of them. ${READERS}`,
    params: templateParamsSchema,
    query: templateQuerySchema,
    responses: { 200: templateDetailsSchema.partial() },
  },
  {
    method: "PATCH",
    path: TEMPLATE,
    summary: "Rename or describe a template",
    description: `What is not sent stays. ${CHANGERS}`,
    params: templateParamsSchema,
    body: templateChangeSchema,
    responses: { 200: templateSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: TEMPLATE,
    summary: "Delete a template",
    description: `For good, with its files. What was made of it stays. ${CHANGERS}`,
    params: templateParamsSchema,
    responses: { 204: null },
    versioned: true,
    right: "delete",
  },
  {
    method: "POST",
    path: `${TEMPLATE}/replace`,
    summary: "Save a template anew",
    description: `Takes the current content of the page or board that it was saved from. Name and description stay, and so does what was made of it. ${CHANGERS} ${SAVERS} 409 when the original is gone. ${HOLDS}`,
    params: templateParamsSchema,
    body: templateReplacementSchema,
    responses: { 200: templateSchema },
    versioned: true,
    errors: [503, 507],
  },
  {
    method: "POST",
    path: `${TEMPLATE}/use`,
    summary: "Make new pages or a new board of a template",
    description: `Creates the pages of the template at the end of the top pages of a project, a teamspace or a personal area, or of those below a page, or the board there. With pageId an existing page without content gets the content of the topmost page and the others below it: it keeps its id and what it has already, gets the title only while it has none, and besides the labels, values of fields and symbol that it lacks. For everybody who sees the template and may edit in the target, which lies in the same workspace and is not archived. Labels that are not in use any more stay out, and so do values that cannot be chosen there. References to something that the account does not see become a text without a name. Nobody is told of it as a mention. 409 when the page has content already. The files are copied, up to ${COPY_MAX_FILES} with ${COPY_MAX_BYTES} bytes together. 503 when there is no time to convert the pages, when the storage fails or something changes meanwhile, and then nothing was created.`,
    params: templateParamsSchema,
    body: templateUseSchema,
    responses: { 201: createdFromTemplateSchema },
    errors: [409, 503, 507],
  },
  {
    method: "GET",
    path: `${TEMPLATE}/parts/{partId}/content`,
    summary: "The content of a page of a template",
    description: `As Markdown unless format says otherwise. What it refers to outside of the template shows its current title, and only if the account may see it. Images and files are read at the address of every file. 404 for a board. ${READERS}`,
    params: templatePartParamsSchema,
    query: pageVersionContentQuerySchema,
    responses: { 200: "page" },
    errors: [409, 503],
  },
  {
    method: "GET",
    path: `${TEMPLATE}/parts/{partId}/svg`,
    summary: "A board of a template as an image",
    description: `Without scripts, its images are loaded with the rights of whoever looks at it. 404 for a page. ${READERS}`,
    params: templatePartParamsSchema,
    responses: { 200: "svg" },
    errors: [409],
  },
];
