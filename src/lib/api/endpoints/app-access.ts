import { z } from "zod";
import { APP_LEVELS } from "@/lib/apps/levels";
import { BASE_VIEW_PRESENTATIONS } from "@/lib/bases/rules";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import { BASE_FIELD_TYPES } from "@/lib/fields/value";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { baseAppParamsSchema } from "./apps";
import { numberFormatSchema } from "./base-fields";
import { workspaceParamsSchema } from "./zugriff";

/** Access to single apps, for those who give it and for those who use an app. Part of the area of the bases. */

const level = z.enum(APP_LEVELS).meta({
  description:
    "view: sees what the app shows. edit: may also change the fields that the app marks as editable, send its forms and press its buttons.",
});
const grantBase = {
  id: z
    .uuid()
    .meta({ description: "What visibleTo in the document of the app takes." }),
  version: z.int().meta({ description: "Needed to change or take it." }),
  level,
};
const grantShape = {
  ...grantBase,
  holder: z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("account"),
        id: z.uuid(),
        name: z.string(),
        email: z.string().nullable().meta({
          description:
            "null for a guest of the workspace who manages the base.",
        }),
        external: z
          .boolean()
          .meta({ description: "Whether it is a guest of the workspace." }),
      }),
      z.object({
        kind: z.literal("group"),
        id: z.uuid(),
        name: z.string().nullable().meta({
          description:
            "null like memberCount for a group that the account may not see.",
        }),
        memberCount: z.int().nullable(),
      }),
      z.object({
        kind: z.literal("invitation"),
        email: z.string(),
        expiresAt: z.string(),
        expired: z.boolean(),
      }),
    ])
    .meta({
      description:
        "Whom it is for. An invitation becomes the account when it is accepted, the grant keeps its id.",
    }),
};
export const APP_GRANT_FIELDS = Object.keys(grantShape);
export const appGrantListQuerySchema = listQuery(
  APP_GRANT_FIELDS,
  APP_GRANT_FIELDS,
);
export const appGrantCursorSchema = z.object({
  rank: z.int().min(1).max(3),
  name: z.string().max(1000),
  id: z.uuid(),
});
export const appGrantParamsSchema = baseAppParamsSchema.extend({
  grantId: z.uuid(),
});
export const appGrantCreationSchema = z.union([
  z.strictObject({
    accountId: z
      .uuid()
      .meta({ description: "A member or guest of the workspace." }),
    level,
  }),
  z.strictObject({
    groupId: z.uuid().meta({
      description:
        "A group of the workspace, for all who are in it. Not in a personal area.",
    }),
    level,
  }),
  z.strictObject({
    email: z.string().max(320).meta({
      description:
        "An address. Whoever is not in the workspace yet comes as a guest first.",
    }),
    name: z.string().max(200).optional().meta({
      description: "Of whoever is invited.",
    }),
    level,
  }),
]);
export const appGrantChangeSchema = z.strictObject({
  version: versionField,
  level,
});
const changedGrantSchema = z.object({
  ...grantBase,
  kind: z.enum(["account", "group", "invitation"]).meta({
    description:
      "Of the holder. invitation: it waits until that is accepted, and nobody has access through it before.",
  }),
});

const lookShape = {
  id: z.uuid(),
  name: z.string(),
  icon: z.string().nullable().meta({
    description: "Name of an icon of Lucide, null without one.",
  }),
  color: z.string().nullable(),
  canEdit: z.boolean().meta({
    description:
      "Whether the account may change the fields that are marked as editable. false for a token that only reads and while the base is archived.",
  }),
};
export const GRANTED_APP_FIELDS = Object.keys(lookShape);
export const grantedAppListQuerySchema = listQuery(
  GRANTED_APP_FIELDS,
  GRANTED_APP_FIELDS,
);
export const grantedAppCursorSchema = z.object({
  name: z.string().max(1000),
  id: z.uuid(),
});
export const appParamsSchema = z.object({ appId: z.uuid() });

const type = z.enum(BASE_FIELD_TYPES);
const option = z.object({ id: z.uuid(), name: z.string(), color: z.string() });
const frame = {
  id: z.string(),
  x: z.int(),
  y: z.int(),
  w: z.int(),
  h: z.int(),
  background: z.boolean().optional(),
};
const color = z.string().optional().meta({
  description: "A name of the palette or #rrggbb.",
});
const colors = { fill: color, textColor: color };
const { sort, group, widths, summaries, imageField, cardSize, chart } =
  baseViewOptionsSchema.shape;
/** A field that a form asks for. */
export const formFieldSchema = z.object({
  fieldId: z.uuid(),
  name: z.string(),
  type,
  required: z.boolean().optional().meta({
    description:
      "true: a form without it is refused. Also when the table demands the field and nothing else fills it.",
  }),
  multiple: z.boolean().optional().meta({
    description:
      "Only of type link: whether it takes several entries. GET the choices of the field for what they can be.",
  }),
  format: numberFormatSchema.optional().meta({
    description: "How a number is shown. Missing for a plain one.",
  }),
  options: z.array(option).optional().meta({
    description:
      "Only of a select: the options that can be chosen, in their order.",
  }),
});
const blockSchema = z.discriminatedUnion("type", [
  z.object({
    ...frame,
    ...colors,
    type: z.literal("text"),
    text: z.string(),
    heading: z.boolean().optional(),
  }),
  z.object({
    ...frame,
    ...colors,
    type: z.literal("field"),
    fieldId: z.uuid(),
    large: z.boolean().optional(),
    editable: z.boolean().optional(),
  }),
  z.object({
    ...frame,
    ...colors,
    type: z.literal("linked"),
    fieldId: z.uuid(),
  }),
  z.object({
    ...frame,
    type: z.literal("view"),
    name: z.string(),
    presentation: z.enum(BASE_VIEW_PRESENTATIONS),
    options: z
      .object({
        fields: z.array(z.uuid()),
        // Without the defaults of a view that is stored: all of it is there.
        sort: sort.unwrap(),
        group: group.unwrap().optional(),
        widths: widths.unwrap(),
        summaries: summaries.unwrap(),
        imageField,
        cardSize,
        chart,
      })
      .meta({
        description:
          "How the view looks, as far as it is about fields that it shows. The first of fields names the entry. A chart has none: it shows what it is divided by and the field of its value, which are in the fields of the app.",
      }),
    editable: z.array(z.uuid()).optional(),
  }),
  z.object({
    ...frame,
    ...colors,
    type: z.literal("form"),
    title: z.string().optional(),
    thanks: z.string().optional(),
    fields: z.array(formFieldSchema),
    closed: z.boolean().optional().meta({
      description:
        "true: nobody can send it right now, because of how its table is set up. Whoever manages the base sees why.",
    }),
  }),
  z.object({
    ...frame,
    ...colors,
    type: z.literal("button"),
    color,
    label: z.string(),
  }),
]);
const openAppSchema = z.object({
  ...lookShape,
  workspaceId: z.uuid(),
  timeZone: z.string().meta({
    description:
      "IANA name of the time zone of the base. Groups by day, week, month and year of a time begin there.",
  }),
  pages: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      symbol: z.string().optional(),
      kind: z.enum(["free", "list"]).meta({
        description:
          "list: the entries of a table, with the blocks for the one that is chosen.",
      }),
      subtitleFieldId: z.uuid().optional(),
      blocks: z.array(blockSchema),
    }),
  ),
  fields: z
    .record(
      z.uuid(),
      z.object({
        name: z.string(),
        type,
        valueType: type.optional().meta({
          description:
            "Only of a lookup and a formula: the type that its values read as. Missing when it tells the account nothing.",
        }),
        format: numberFormatSchema.optional().meta({
          description:
            "How a number is shown, also one that a lookup or a formula comes to. Missing for a plain number and for everything else.",
        }),
        options: z.array(option).optional().meta({
          description:
            "The options that can be chosen, in their order. Only of a field that the account can change in one of the pages.",
        }),
      }),
    )
    .meta({
      description: "By their id the fields that pages and blocks show.",
    }),
});

const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});
const GRANTS = "/api/v1/bases/{baseId}/apps/{appId}/access";
const GRANT = `${GRANTS}/{grantId}`;
const RULE =
  "Needs the permission to manage the base and a session, a token answers 403 token_not_allowed.";
const ARCHIVED = "An archived base answers 409 base_archived.";

export const appAccessEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: GRANTS,
    summary: "Who has access to an app",
    description: `${RULE} People, then groups, then open invitations, each by name, paged with limit and cursor. Whoever sees the base uses its published apps without being listed here.`,
    params: baseAppParamsSchema,
    query: appGrantListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(grantShape).partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "POST",
    path: GRANTS,
    summary: "Give access to an app",
    description: `${RULE} To an account, a group or an address, without any right in the base. An address that is not in the workspace gets a guest account by an invitation, which needs the permission to manage members and two-factor authentication as well. A base in a personal area takes no groups. ${ARCHIVED} 409 conflict for whoever has access already.`,
    params: baseAppParamsSchema,
    body: appGrantCreationSchema,
    responses: { 201: changedGrantSchema },
    errors: [409, 503],
  },
  {
    method: "PATCH",
    path: GRANT,
    summary: "Change the access to an app",
    description: `${RULE} ${ARCHIVED}`,
    params: appGrantParamsSchema,
    body: appGrantChangeSchema,
    responses: { 200: changedGrantSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: GRANT,
    summary: "Take the access to an app",
    description: `${RULE} It counts at once, also in an archived base. What is held back for it in the app is then for nobody else but those it names besides.`,
    params: appGrantParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/apps",
    summary: "The apps of a workspace that the account has access to",
    description:
      "Through a grant for the account itself or one of its groups, by name, paged with limit and cursor. Apps that it only finds in a base are not listed. Empty for a token that is restricted to places or leaves out personal areas.",
    params: workspaceParamsSchema,
    query: grantedAppListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(lookShape).partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "GET",
    path: "/api/v1/apps/{appId}",
    summary: "An app as whoever uses it gets it",
    description:
      "For whoever has access to it or sees its base. Its pages with their blocks and the names of the fields that they show. Nothing tells of its base, of a version or of what is held back. 404 for an app that is unknown, not published, in the trash or not for the account, always the same, and for a token that is restricted to places or leaves out personal areas unless it reaches the base. The entries are not in it.",
    params: appParamsSchema,
    responses: { 200: openAppSchema },
  },
];
