import { z } from "zod";
import {
  APP_ADDRESS_MAX_LENGTH,
  APP_ADDRESS_MIN_LENGTH,
} from "@/lib/apps/address-rules";
import {
  APP_TEMPLATES,
  appSchema,
  appViewsSchema,
  MAX_APP_BYTES,
  MAX_VIEWS_BYTES,
} from "@/lib/apps/format";
import {
  BASE_DESCRIPTION_MAX_LENGTH,
  BASE_NAME_MAX_LENGTH,
} from "@/lib/bases/rules";
import { appGapSchema, versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { actorSchema } from "./aufgaben";
import { baseRestorationSchema, trashedSchema } from "./base-trash";
import { baseParamsSchema } from "./zugriff";

/** Apps over the tables of a base, part of the area of the bases. */

const uuid = z.uuid().nullable();
const look = {
  name: z.string().meta({
    description: `1 to ${BASE_NAME_MAX_LENGTH} characters after trimming, in one line. Several apps may have the same.`,
  }),
  description: z.string().meta({
    description: `Plain text, at most ${BASE_DESCRIPTION_MAX_LENGTH} characters after trimming.`,
  }),
  icon: z.string().nullable().meta({
    description:
      "Name of an icon in the library of Qatlas One, a selection of Lucide, such as wine. null for none.",
  }),
  color: z.string().nullable().meta({ description: "#rrggbb, null for none." }),
};
const appShape = {
  id: z.uuid(),
  baseId: z.uuid(),
  name: z.string(),
  description: z
    .string()
    .meta({ description: "Plain text, empty without one." }),
  icon: z
    .string()
    .nullable()
    .meta({ description: "Name of an icon of Lucide, null without one." }),
  color: z.string().nullable(),
  address: z.string().nullable().meta({
    description:
      "The name in its address, which is /a/{address} on this instance. null while there is none, then its id stands there.",
  }),
  publishedAt: z.string().nullable().meta({
    description:
      "Since when it is what others see of it now, ISO 8601 in UTC. null while it is not published.",
  }),
  management: z
    .object({
      version: z.int().meta({
        description:
          "Of name, description, icon, color, address, showsAtSignIn and place. Needed to change or delete the app.",
      }),
      showsAtSignIn: z.boolean().meta({
        description:
          "Whether the sign-in at its address shows name, icon and color, and what signIn of the published document sets, to everybody who opens it. false: it looks like that of an address without an app. Never for an app that is not published or in a personal area.",
      }),
      draftVersion: z.int().meta({
        description:
          "Of the draft. Needed to save, publish or replace the draft.",
      }),
      published: z.int().nullable().meta({
        description:
          "Number of the version in use, null while it is not published.",
      }),
      createdAt: z.string(),
      createdBy: uuid.meta({ description: "Id of the account." }),
      createdByToken: uuid.meta({
        description: "Id of the API token of the agent, null for a person.",
      }),
      updatedAt: z.string().meta({ description: "Of the same as version." }),
      updatedBy: uuid,
      updatedByToken: uuid,
    })
    .nullable()
    .meta({
      description: "null unless the account may manage the base.",
    }),
};
export const baseAppSchema = z.object(appShape);
export const BASE_APP_CORE_FIELDS = ["id", "name", "publishedAt"] as const;
export const baseAppListQuerySchema = listQuery(
  Object.keys(appShape),
  BASE_APP_CORE_FIELDS,
);

const document = appSchema.meta({
  description: `The whole app: its pages in their order, each with its blocks on a grid of 12 columns. version is that of the format, always 1 for now. Tables, fields, views and rules are named by their ids. At most ${MAX_APP_BYTES} bytes as JSON.`,
});
/** Described once, because it is long. What is sent the operation judges itself, to tell page and block. */
const unjudged = z.unknown();
const DESCRIBED = "In the form that PUT of the draft describes.";
const shownDocument = z.record(z.string(), z.unknown()).meta({
  description: `The pages and blocks, and signIn for whoever manages the base. ${DESCRIBED}`,
});
const gaps = z.array(appGapSchema).meta({
  description:
    "What in it leads nowhere by now, such as a field that was deleted. Others see nothing in its place, and it works again once it is restored. Empty when everything works.",
});

export const baseAppPageCreationSchema = z.strictObject({
  template: z.enum(APP_TEMPLATES).meta({
    description:
      "details: the entries as a list, with the image, the name and a few fields of the chosen one. dashboard: figures, a chart and a list. gallery: cards with an image, needs a field of type file. board: cards in columns, needs a field of type single_select or person. form: adds entries to the table, asks for its first fields. empty: nothing yet.",
  }),
  name: z.string().max(200).regex(/\S/).meta({
    description: "Of the page, 1 to 200 characters.",
  }),
  tableId: z.uuid().optional().meta({
    description:
      "The table whose fields fill the page. Needed for every template but empty.",
  }),
});
export const baseAppCreationSchema = z
  .strictObject({
    name: look.name,
    description: look.description.optional(),
    icon: look.icon.optional(),
    color: look.color.optional(),
    document: unjudged.optional().meta({
      description: `The first draft, an app without pages when left out. ${DESCRIBED}`,
    }),
    page: baseAppPageCreationSchema.optional().meta({
      description:
        "Instead of document: a first page from a template, as POST of app-pages makes it.",
    }),
  })
  .refine(({ document, page }) => document === undefined || !page, {
    path: ["page"],
    message: "Send either 'document' or 'page'.",
  });
export const baseAppChangeSchema = z
  .strictObject({
    version: versionField,
    name: look.name.optional(),
    description: look.description.optional(),
    icon: look.icon.optional(),
    color: look.color.optional(),
    after: z.uuid().nullable().optional().meta({
      description:
        "Another app of this base to stand directly behind, null for the front.",
    }),
    address: z
      .string()
      .nullable()
      .optional()
      .meta({
        description: `The name in its address /a/{address}, null for none. ${APP_ADDRESS_MIN_LENGTH} to ${APP_ADDRESS_MAX_LENGTH} characters: a to z, 0 to 9 and single hyphens between them, capitals become small. No other app of the instance may have or have had it. Former names go on leading to the app.`,
      }),
    showsAtSignIn: z.boolean().optional().meta({
      description:
        "false: the sign-in at its address tells nobody that there is an app. true from the start.",
    }),
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) => key !== "version" && value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  );
export const baseAppDuplicationSchema = z.strictObject({ name: look.name });
const draftVersion = versionField.meta({
  description:
    "The version of the draft this is based on, draftVersion of the app. Required here or in If-Match.",
});
export const baseAppDraftSchema = z.strictObject({
  version: draftVersion,
  document,
});
export const baseAppDraftVersionSchema = z.strictObject({
  version: draftVersion,
});

/** What the route checks of it. */
export const baseAppDraftInputSchema = baseAppDraftSchema.extend({
  document: unjudged,
});

export const baseAppParamsSchema = baseParamsSchema.extend({
  appId: z.uuid(),
});
export const baseAppVersionParamsSchema = baseAppParamsSchema.extend({
  number: z.coerce
    .number()
    .int()
    .min(1)
    .max(2_147_483_647)
    .meta({ description: "Number of the version." }),
});

const versionShape = {
  number: z.int().meta({ description: "Rises with every publication." }),
  publishedAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  publishedBy: actorSchema,
};
export const BASE_APP_VERSION_FIELDS = Object.keys(versionShape);
export const baseAppVersionListQuerySchema = listQuery(
  BASE_APP_VERSION_FIELDS,
  BASE_APP_VERSION_FIELDS,
);
export const baseAppVersionCursorSchema = z.object({ number: z.int().min(1) });

const views = appViewsSchema.meta({
  description:
    "The views that the document names, by their id, as they were when it was published. A later change of a view changes no app until it is published again.",
});
const savedDraftSchema = z.object({
  version: z.int().meta({ description: "Of the draft from now on." }),
  gaps,
});

const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});
const APPS = "/api/v1/bases/{baseId}/apps";
const APP = `${APPS}/{appId}`;
const DRAFT = `${APP}/draft`;
const VERSIONS = `${APP}/versions`;
const VERSION = `${VERSIONS}/{number}`;
const RULE =
  "Needs the permission to manage the base. An archived base answers 409 base_archived.";
const READ_RULE = "Needs the permission to manage the base.";
const BUILDING = [
  "To build one: create the tables, their fields and views first. A view has to be shared, a personal one is refused. Then create the app with its document, or save the draft later, and publish it.",
  "A document is {version: 1, pages, signIn}, signIn may be left out. A page of kind free is a surface about no single entry. One of kind list shows the entries of tableId with their details: blocks of the types field and linked are only there, about the entry that is chosen. Pages and blocks carry an id that the caller makes up. Blocks lie on 12 columns by x, y, w and h in whole numbers, must not lie on each other and may leave rows empty. On a narrow screen they stand below each other, by y and then x.",
  "What an app shows or lets others change is always named: without editable a field is only read, and a field that is added to a table later is in no app by itself.",
  "signIn is how the sign-in at the address of the app looks: its arrangement, background and texts. A picture of its own is a file that was uploaded to the base before.",
  "Everything that is bound has to be in the same base. A block of type button needs a rule that a button field of a table sets off. On a page of kind list that is the table of the page, and it starts the rule for the entry that is chosen. On one of kind free it needs entryId, an entry of the table of the rule. Only a person makes rules, in the app. visibleTo takes ids of grants that this app has, which only a person gives, so a new app and a copy have none.",
].join(" ");
const REFUSALS =
  "400 invalid_app when the document is not in the format, with the page, block and path of each issue in appIssues. 400 invalid_bindings when it binds to something that is not there or does not fit, with page and block in appGaps.";

const TEMPLATE_REFUSALS =
  "400 unknown_table when the base has no such table, 400 unfit_table when the table lacks a field that the template needs. While the base is protected, a template with views that it does not have yet answers 409 base_locked or 403 base_restricted.";

export const appsEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: APPS,
    summary: "The apps of a base",
    description: `Apps are interfaces of their own over the tables of a base. In their order, paged with limit and cursor. Whoever only sees the base gets those that are published, whoever may manage it all of them. Without fields only ${BASE_APP_CORE_FIELDS.join(", ")} are returned.`,
    params: baseParamsSchema,
    query: baseAppListQuerySchema,
    responses: {
      200: z.object({ data: z.array(baseAppSchema.partial()), nextCursor }),
    },
  },
  {
    method: "POST",
    path: APPS,
    summary: "Create an app",
    description: `${RULE} It stands behind all others, without pages unless a document or a page from a template is sent, and is not published. ${BUILDING} ${REFUSALS} ${TEMPLATE_REFUSALS}`,
    params: baseParamsSchema,
    body: baseAppCreationSchema,
    responses: { 201: baseAppSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: "/api/v1/bases/{baseId}/app-pages",
    summary: "Make a page of an app from a template",
    description: `${RULE} Returns a page that is filled with the fields of the table and lets nobody change anything. It is stored in no app: add it to pages of the document and save the draft. Where the template shows views, the base gets them as shared ones, unless it has the same already. ${TEMPLATE_REFUSALS}`,
    params: baseParamsSchema,
    body: baseAppPageCreationSchema,
    responses: {
      201: z.object({
        page: z.record(z.string(), z.unknown()).meta({
          description:
            "The page with its blocks, as pages of a document takes it.",
        }),
      }),
    },
    errors: [409],
  },
  {
    method: "GET",
    path: APP,
    summary: "One app",
    description:
      "Without its content. For everybody who may see the base. An app that is not published answers 404 unless the account may manage the base.",
    params: baseAppParamsSchema,
    responses: { 200: baseAppSchema },
  },
  {
    method: "PATCH",
    path: APP,
    summary: "Change what an app is called, its look, its address or its place",
    description: `${RULE} It counts at once, also for a published app, and not for the version of the draft. 400 invalid_after when after names the app itself or none of this base. 409 address_taken when another app has or had the name. Returns it with its new version.`,
    params: baseAppParamsSchema,
    body: baseAppChangeSchema,
    responses: { 200: baseAppSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: APP,
    right: "delete",
    summary: "Move an app to the trash",
    description: `${RULE} Whoever uses it loses it at once. Its draft and versions go along, tables and entries stay. Needs the version of the app in If-Match, not that of the draft. Until restorableUntil it can be restored, meanwhile only the trash of the base shows it, to those who may manage the base.`,
    params: baseAppParamsSchema,
    responses: { 200: trashedSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${APP}/restore`,
    summary: "Restore an app from the trash",
    description: `${RULE} It comes back where it stood with its draft and versions, and published if it was. Needs the version from the trash. 404 for one that is not in the trash, or not any more.`,
    params: baseAppParamsSchema,
    body: baseRestorationSchema,
    responses: { 200: baseAppSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${APP}/duplicate`,
    summary: "Duplicate an app",
    description: `${RULE} The copy has the draft of the app, under the name sent. It stands directly behind it, has no versions and is not published.`,
    params: baseAppParamsSchema,
    body: baseAppDuplicationSchema,
    responses: { 201: baseAppSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: DRAFT,
    summary: "The draft of an app",
    description: `${READ_RULE} What is being built, which nobody else notices until it is published.`,
    params: baseAppParamsSchema,
    responses: {
      200: z.object({
        document: shownDocument,
        version: z.int().meta({
          description: "Needed to save or publish the draft.",
        }),
        updatedAt: z.string(),
        updatedBy: uuid,
        updatedByToken: uuid,
        gaps,
      }),
    },
  },
  {
    method: "PUT",
    path: DRAFT,
    summary: "Save the draft of an app",
    description: `${RULE} Replaces the whole document, so read it first and send it back with the changes and the ids it had. Nobody else sees any of it before it is published. ${BUILDING} ${REFUSALS} A binding that the stored draft has already may stay as it is, even when it leads nowhere by now.`,
    params: baseAppParamsSchema,
    body: baseAppDraftSchema,
    responses: { 200: savedDraftSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${APP}/publish`,
    summary: "Publish the draft of an app",
    description: `${RULE} Replaces at once what everybody who uses the app gets, with a copy of the views it names. The former version stays and can be brought back. Which field names the entries of a table, the first one, counts as it is now until the next time. The same draft again changes nothing as long as the views and these fields are the same. Publishing is allowed with gaps, others see nothing there. 403 for an app that everybody on the internet opens: only a person publishes that one. 413 when the views have more than ${MAX_VIEWS_BYTES} bytes of settings.`,
    params: baseAppParamsSchema,
    body: baseAppDraftVersionSchema,
    responses: {
      200: z.object({
        number: z.int().meta({ description: "Of the version in use." }),
        isNew: z.boolean().meta({
          description:
            "false when the draft, its views and the first fields of its tables are as they were published last.",
        }),
        gaps,
      }),
    },
    versioned: true,
    errors: [413],
  },
  {
    method: "GET",
    path: `${APP}/published`,
    summary: "The content of an app as whoever uses it gets it",
    description:
      "For everybody who may see the base, 404 while it is not published. Without visibleTo, presets and conditions, which only the server applies, and without what leads nowhere. Pages and blocks with visibleTo are only there for whoever may manage the base, a grant of the app counts for GET /api/v1/apps/{appId} alone. The entries themselves are not in it.",
    params: baseAppParamsSchema,
    responses: { 200: z.object({ document: shownDocument, views }) },
  },
  {
    method: "GET",
    path: VERSIONS,
    summary: "The published versions of an app",
    description: `${READ_RULE} The last one, which is in use, comes first, paged with limit and cursor. Without their content.`,
    params: baseAppParamsSchema,
    query: baseAppVersionListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(versionShape).partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "GET",
    path: VERSION,
    summary: "One published version of an app",
    description: `${READ_RULE} The document and its views as they were published.`,
    params: baseAppVersionParamsSchema,
    responses: {
      200: z.object({ ...versionShape, document: shownDocument, views, gaps }),
    },
  },
  {
    method: "POST",
    path: `${VERSION}/restore`,
    summary: "Make a published version the draft again",
    description: `${RULE} Replaces the draft, publish it afterwards to bring the version back for everybody. The views count as they are now, not as they were then.`,
    params: baseAppVersionParamsSchema,
    body: baseAppDraftVersionSchema,
    responses: { 200: savedDraftSchema },
    versioned: true,
  },
];
