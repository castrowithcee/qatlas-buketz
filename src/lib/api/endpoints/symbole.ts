import { z } from "zod";
import {
  SYMBOL_IMAGE_MAX_BYTES,
  SYMBOL_IMAGE_TYPES,
} from "@/lib/symbols/rules";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { baseParamsSchema } from "./bases";
import { pageParamsSchema, teamspaceParamsSchema } from "./projektwissen";
import { projectParamsSchema, workspaceParamsSchema } from "./zugriff";

export const symbolSchema = z.object({
  kind: z.enum(["workspace", "project", "teamspace", "base", "page"]).meta({
    description: "What the symbol belongs to.",
  }),
  id: z.uuid().meta({ description: "Id of the object the symbol belongs to." }),
  icon: z.string().nullable().meta({
    description:
      "Name of an icon of Lucide, null without one and for one that Buketz no longer has.",
  }),
  color: z.string().nullable().meta({
    description:
      "#rrggbb in lower case, null without one. A project without one shows the color of the project itself.",
  }),
  showsImage: z.boolean().meta({
    description: "Whether the image is shown instead of the icon.",
  }),
  image: z
    .object({
      id: z.uuid().meta({ description: "Another image has another id." }),
      contentType: z.enum(
        Object.keys(SYMBOL_IMAGE_TYPES) as (keyof typeof SYMBOL_IMAGE_TYPES)[],
      ),
      size: z.int().meta({ description: "In bytes." }),
    })
    .nullable()
    .meta({
      description:
        "Kept while the icon is shown, until somebody removes it. null without one.",
    }),
  pendingImage: z
    .object({
      state: z.enum(["pending", "blocked"]).meta({
        description:
          "pending: waits for the virus scan, everything stays as it is until then. blocked: discarded because of a finding.",
      }),
      threat: z
        .string()
        .optional()
        .meta({ description: "The finding, only with blocked." }),
    })
    .nullable()
    .meta({
      description:
        "An image that is not in use yet. Only for the account that sent it, null for everybody else.",
    }),
  version: z.int().min(0).meta({
    description:
      "Needed to change the symbol. 0 until something was chosen. It is not the version of the object, and it also goes up when the virus scan releases an image.",
  }),
});
export const SYMBOL_CORE_FIELDS = ["kind", "id", "icon", "color"] as const;
export const symbolListQuerySchema = listQuery(
  Object.keys(symbolSchema.shape),
  SYMBOL_CORE_FIELDS,
);
export const symbolCursorSchema = z.object({ id: z.uuid() });

export const symbolChangeSchema = z
  .strictObject({
    version: z.int().min(0).max(999_999_999).optional().meta({
      description:
        "The version this change is based on, 0 while nothing was chosen. Required here or in If-Match.",
    }),
    icon: z.string().nullable().optional().meta({
      description:
        "Name of an icon in the library of Buketz, a selection of Lucide. null removes it. With an icon the image is no longer shown unless showsImage is sent as well, but it is kept.",
    }),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .nullable()
      .optional()
      .meta({
        description:
          "#rrggbb, null removes it. The color of a project follows with the nearest one of its palette, null removes that as well. A color that is set on the project itself ends this one.",
      }),
    showsImage: z.boolean().optional().meta({
      description: "true needs an image, one that is still pending included.",
    }),
  })
  .refine(
    ({ icon, color, showsImage }) =>
      icon !== undefined || color !== undefined || showsImage !== undefined,
    "Send 'icon', 'color' or 'showsImage'.",
  );

/** The parameters that name the object, by its kind. */
export const symbolParamsSchemas = {
  workspace: workspaceParamsSchema,
  project: projectParamsSchema,
  teamspace: teamspaceParamsSchema,
  base: baseParamsSchema,
  page: pageParamsSchema,
};

const TARGETS = [
  {
    kind: "workspace",
    path: "/api/v1/workspaces/{workspaceId}",
    reads: "For every member of the workspace.",
    writes:
      "Only for an owner with two-factor authentication and with a session, a token answers 403.",
  },
  {
    kind: "project",
    path: "/api/v1/projects/{projectId}",
    reads: "For every member of the project.",
    writes: "Needs the permission to manage the project.",
  },
  {
    kind: "teamspace",
    path: "/api/v1/teamspaces/{teamspaceId}",
    reads: "For everybody who may see the teamspace.",
    writes: "Needs the permission to manage the teamspace.",
  },
  {
    kind: "base",
    path: "/api/v1/bases/{baseId}",
    reads: "For everybody who may see the base.",
    writes: "Needs the permission to manage the base.",
  },
  {
    kind: "page",
    path: "/api/v1/pages/{pageId}",
    reads: "For everybody who may see the page.",
    writes: "Needs the permission to edit in the place of the page.",
  },
] as const;

const symbolEndpointsOf = ({
  kind,
  path,
  reads,
  writes,
}: (typeof TARGETS)[number]): Endpoint[] => {
  const params = symbolParamsSchemas[kind];
  const symbol = `${path}/symbol`;
  const image = `${symbol}/image`;
  return [
    {
      method: "GET",
      path: symbol,
      summary: `The symbol of a ${kind}`,
      description: `The icon with its color or the image beside the name. ${reads}`,
      params,
      responses: { 200: symbolSchema },
    },
    {
      method: "PATCH",
      path: symbol,
      summary: `Choose the symbol of a ${kind}`,
      description: `${writes} What is not sent stays. The version of the ${kind} does not change${kind === "project" ? " unless its color does" : ""}, the changes of the workspace name it as symbol. 400 unknown_icon for a name that is not in the library, no_image for showsImage without an image.`,
      params,
      body: symbolChangeSchema,
      responses: { 200: symbolSchema },
      versioned: true,
    },
    {
      method: "GET",
      path: image,
      summary: `The image of a ${kind}`,
      description: `The content of the image, also while the icon is shown. ${reads} 404 without one and for one that is still pending.`,
      params,
      responses: { 200: "binary" },
    },
    {
      method: "PUT",
      path: image,
      summary: `Set the image of a ${kind}`,
      description: `${writes} The body is the image itself, a PNG, JPEG or WebP of at most ${SYMBOL_IMAGE_MAX_BYTES} bytes. Its type is determined from the content, anything else, SVG included, answers 400 unsupported_type. It is shown as a square, so send one, and it replaces the one before. The virus scan comes first: until it has released the image everything stays as it is.`,
      params,
      body: "binary",
      responses: { 200: symbolSchema },
      versioned: true,
      errors: [413],
    },
    {
      method: "DELETE",
      path: image,
      summary: `Remove the image of a ${kind}`,
      description: `${writes} Also removes one that is pending. The icon is shown again. Returns the symbol with its new version.`,
      params,
      responses: { 200: symbolSchema },
      versioned: true,
    },
  ];
};

export const symboleEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/symbols",
    summary: "The symbols in a workspace",
    description:
      "All that were chosen for the workspace itself, its projects, teamspaces, bases and pages, as far as the account may see them, by the id of the object, paged with limit and cursor. What is missing has none. Without fields only kind, id, icon and color are returned.",
    params: workspaceParamsSchema,
    query: symbolListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(symbolSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  ...TARGETS.flatMap(symbolEndpointsOf),
];
