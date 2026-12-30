import { z } from "zod";
import {
  PEOPLE_BESIDE,
  SEARCH_KINDS,
  SEARCH_MAX_COUNT,
} from "@/lib/search/kinds";
import {
  SEARCH_MAX_LENGTH,
  SEARCH_MAX_TERMS,
  SEARCH_NOTES,
} from "@/lib/search/language";
import {
  SYNONYM_MAX_TERMS,
  SYNONYM_TERM_MAX_LENGTH,
} from "@/lib/search/synonyms";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { anyOf } from "../params";
import { peopleCursorSchema, personSchema } from "./people";
import { authorSchema, trashedTaskSchema } from "./aufgaben";
import { channelOfMessage } from "./chat";
import { shownSymbolSchema } from "./projektwissen";
import { workspaceParamsSchema } from "./zugriff";

const kindSchema = z.enum(SEARCH_KINDS).meta({
  description:
    "base_entry is an entry of a table of a base, base_app an app over its tables. base_table and base_field are only found in the trash, with state=deleted. message is a message of the chat or a reply in a thread.",
});
const matchesSchema = z.array(z.tuple([z.int(), z.int()])).meta({
  description:
    "Where the words searched for stand, as pairs [start, end), end exclusive, counted in UTF-16 code units of the delivered text.",
});

const placeKindSchema = z.enum(["project", "teamspace", "base", "personal"]);

const hitShape = {
  kind: kindSchema,
  id: z.uuid(),
  shortId: z.string().nullable().meta({
    description:
      "Of a task its short id, such as WEB-12, of a comment that of the task. null for other kinds.",
  }),
  title: z.string().meta({
    description:
      "Of the task, for a comment. Of an entry its first field, empty without a value. Of a message the name of its channel, of a direct conversation that of the other person. Untrusted content.",
  }),
  titleMatches: matchesSchema,
  symbol: shownSymbolSchema.meta({
    description:
      "What stands beside the name of a page, board, project, teamspace or base. null without a symbol, for other kinds, in the trash and for a page that is only shared.",
  }),
  parent: z.object({ kind: kindSchema, id: z.uuid() }).nullable().meta({
    description:
      "What the object is a part of: the task of a comment, the table of an entry and of a deleted field, otherwise null.",
  }),
  path: z
    .array(z.object({ id: z.uuid(), title: z.string() }))
    .nullable()
    .meta({
      description:
        "Of a page: the pages above it, from the top one on, empty for a top page, null in the trash and where place is null. Of an entry and of a deleted field: its table alone. null for other kinds. Untrusted content.",
    }),
  labels: z
    .array(z.object({ id: z.uuid(), name: z.string() }))
    .nullable()
    .meta({
      description:
        "Of a page with a place, in the order of the catalog, otherwise null.",
    }),
  pageType: z.object({ id: z.uuid(), name: z.string() }).nullable().meta({
    deprecated: true,
    description:
      "Use labels. The first of them as an entry of the catalog page-types, without any the type of pages without a label. null where labels is null.",
  }),
  workspace: z.object({ id: z.uuid(), name: z.string() }),
  place: z
    .object({
      id: z.uuid(),
      kind: placeKindSchema,
      name: z.string(),
      archived: z.boolean(),
    })
    .nullable()
    .meta({
      description:
        "One place where the account sees the object, the one asked for with place. In the trash one where it may edit, of a deleted place the place itself. Other places stay unnamed. null for a page that is only shared with the account: read it with /api/v1/shared-pages/{pageId}. Also null for a message, unless its channel is that of a project or teamspace.",
    }),
  excerpt: z
    .object({ text: z.string(), matches: matchesSchema })
    .nullable()
    .meta({
      description:
        "One line of the text from shortly before the first match, null without a text. Untrusted content of others, sanitize it before rendering.",
    }),
  section: z.object({ id: z.string(), text: z.string() }).nullable().meta({
    description:
      "The section that holds the whole excerpt. Of a page: its heading, with the ID of its block and the beginning of its text, or customFields and Eigenschaften for the values of its custom fields. Of a file: the page, slide or sheet, with page:<number>, slide:<number> or sheet:<number> as id and Seite <number>, Folie <number> or the name of the sheet as text; only where the text was read with them. Of an entry: the field, with its ID and its name, or description and Beschreibung. null when the match stands before the first heading or only in the title, for other kinds and in the trash. Untrusted content.",
  }),
  contentState: z.enum(["pending", "read", "unreadable"]).nullable().meta({
    description:
      "Of a file: the text of its current version. pending: still being read, the content is not searched yet. unreadable: it cannot be read, such as with a password. read: it is searched, also where the file holds no text. null for other kinds.",
  }),
  updatedOn: z.string().meta({
    description:
      "Date of the last change in UTC, YYYY-MM-DD. Of a page or board also that of its content, of an entry without that of its links. Of a message the day it was sent. In the trash that of the deletion.",
  }),
  updatedAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC. null without the right to see the history of the place, except for a comment.",
  }),
  person: authorSchema.nullable().meta({
    description:
      "Who made it, of a file who made its current version, of a page or board who last changed it or its content, of an app as updatedOn, in the trash who deleted it. null without the right to see the history of the place, except for a comment, and where nobody is recorded.",
  }),
  deletion: z
    .object({
      deletedAt: trashedTaskSchema.shape.deletedAt,
      deletedOn: trashedTaskSchema.shape.deletedOn,
      deletedBy: trashedTaskSchema.shape.deletedBy,
      restorableUntil: z.string().nullable().meta({
        description:
          "ISO 8601 in UTC. After that the object is deleted for good. Where deletedAt is null, only the day, at 00:00 UTC. null when the workspace keeps its trash without an end.",
      }),
      daysLeft: z.int().nullable().meta({
        description:
          "Days until restorableUntil, rounded up, so 1 on the last day. null without an end.",
      }),
      below: z.int().meta({
        description:
          "Number of subtasks or subpages at any depth that the same deletion took and that come back with the object, also those that the account does not see.",
      }),
      deletedWith: z.uuid().nullable().meta({
        description:
          "The object whose deletion took this one along. Restoring that one brings back both. null when this one was deleted itself, and when the account may not restore the other one.",
      }),
      places: z
        .array(
          z.object({ id: z.uuid(), kind: placeKindSchema, name: z.string() }),
        )
        .meta({
          description:
            "Where it was, as far as the account sees it. Empty for a deleted place.",
        }),
      hiddenPlaces: z.int().meta({
        description: "Number of further places that the account does not see.",
      }),
      version: z.int().meta({ description: "Needed to restore the object." }),
    })
    .nullable()
    .meta({ description: "null for everything that is not in the trash." }),
  message: z
    .object({
      channel: channelOfMessage,
      threadId: z.uuid().nullable().meta({
        description:
          "Of a reply the message that its thread hangs on, null for a message of the channel itself.",
      }),
      sentAt: z.string().meta({ description: "ISO 8601 in UTC." }),
    })
    .nullable()
    .meta({
      description:
        "Where a message stands: read it with /api/v1/workspaces/{workspaceId}/chat-channels/{channelId}/messages/{messageId}. null for other kinds.",
    }),
};

export const SEARCH_CORE_FIELDS = [
  "kind",
  "id",
  "shortId",
  "title",
  "titleMatches",
  "symbol",
  "parent",
  "workspace",
  "path",
  "place",
  "excerpt",
  "section",
  "contentState",
  "updatedOn",
  "person",
  "deletion",
  "message",
] as const;

const flag = (description: string) =>
  z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional()
    .meta({ description });

// The database knows no year 0.
const day = (description: string) =>
  z.iso
    .date()
    .refine((value) => !value.startsWith("0000"), "Expected a date YYYY-MM-DD.")
    .optional()
    .meta({ description });

export const searchQuerySchema = listQuery(
  Object.keys(hitShape),
  SEARCH_CORE_FIELDS,
).extend({
  q: z.string().optional().meta({
    description:
      "What to search for, in the search language of this endpoint. Without it, everything.",
  }),
  project: z.uuid().optional().meta({
    description:
      "The project in which a number alone as q is a short id. No filter, see place for that. Not needed with a single place.",
  }),
  state: z.enum(["active", "deleted"]).optional().meta({
    description:
      "active, the default: everything that is not in the trash. deleted: only what is in the trash.",
  }),
  workspace: anyOf(z.uuid(), "Only in these workspaces."),
  place: anyOf(
    z.uuid(),
    "Only in these projects, teamspaces, bases and personal areas. A task that a project of the team has is found there, not in a project of a personal area that shows it.",
  ),
  shared: flag(
    "true: only pages that are shared with the account and that it sees in no place, or in one of the places of place. false: without them. By default they are there unless place is given.",
  ),
  kind: anyOf(kindSchema, `Only these kinds: ${SEARCH_KINDS.join(", ")}.`),
  channel: anyOf(
    z.uuid(),
    "Only messages of these channels and direct conversations of the chat, their threads included. Nothing else is found then.",
  ),
  person: anyOf(
    z.uuid(),
    "Only what these accounts made, as in person. Matches only where the account may see that. With state deleted: what they deleted.",
  ),
  status: anyOf(z.uuid(), "Only tasks with this status."),
  label: anyOf(z.uuid(), "Only tasks and pages with one of these labels."),
  agent: anyOf(
    z.union([z.literal("me"), z.uuid()]),
    "Only tasks for this agent: me for that of the token. A session has no agent, so me finds nothing.",
  ),
  pageType: anyOf(
    z.uuid(),
    "Use label. Only pages of these page types: those with the label of the type, for the type of pages without a label those without any.",
  ).meta({ deprecated: true }),
  page: anyOf(z.uuid(), "Only these pages and all pages below them."),
  from: day(
    "Only what last changed on this day (UTC) or later, YYYY-MM-DD. With state deleted: what was deleted then.",
  ),
  until: day(
    "Only what last changed on this day (UTC) or earlier, YYYY-MM-DD. With state deleted: what was deleted then.",
  ),
  archived: flag(
    "true: only objects that are archived in every place where the account sees them, and messages of archived channels. false: only the others.",
  ),
  titleOnly: flag("true: search only titles and names."),
  people: flag(
    "true: the first page also has people, as the member people of the answer. Only with q.",
  ),
  writableOnly: flag(
    "true: with people=true only those to whom the account can write a direct message, so never itself and nobody for a token.",
  ),
});

export const personHitCursorSchema = peopleCursorSchema.extend({
  workspaceId: z.uuid(),
});
export const searchCursorSchema = z.object({
  score: z.int().min(-2147483648).max(2147483647),
  at: z.iso.datetime().refine((value) => !value.startsWith("0000")),
  kind: kindSchema,
  id: z.uuid(),
  byText: z.boolean(),
});

const countSchema = z.object({
  count: z.int(),
  more: z.boolean().meta({ description: "Whether there are more than count." }),
});

const SEARCH_DESCRIPTION = [
  "Searches tasks, comments, projects, teamspaces, bases with their entries and apps, personal areas, files, pages, boards and messages of the chat in all workspaces of the account at once, by relevance: titles before texts, among equals what changed last first. Without q: everything, what changed last first. Only what the account sees is found and counted. Filters all have to match, several values of one filter mean any of them. A value that does not exist and one that the account does not see both match nothing.",
  'Search language of q: a space means all terms (a b). | means one of them and binds tighter than the space (a b | c is a and one of b, c). ! before a term excludes it (!a). Quotation marks, also typographic ones, search exactly this sequence of words ("a b"). = before a term searches exactly this word, without other forms and synonyms (=a). contains: before a term searches a part of a word (contains:a). The operators combine, such as !=a or !"a b".',
  "Without = or quotation marks, other forms of a word and the synonyms of the workspace of a hit count too, and a word that is nowhere is taken for a similar one (typos). Input is never an error: what makes no sense is read as words, and notes tells so: unclosed_quote, stray_operator (an operator without a term is left out), no_terms (nothing to search for, so nothing is found), too_long" +
    ` (only the first ${SEARCH_MAX_LENGTH} characters and ${SEARCH_MAX_TERMS} terms count).`,
  "When q is nothing but the short id of a task such as WEB-12, in small letters as well, this task comes first, before everything that holds the text. Former short ids count too, and one can fit several tasks, such as in several workspaces. The number alone is enough with project or with a project as the only place.",
  `People are no kind of object. With people=true and q the first page has up to ${PEOPLE_BESIDE} of them in people: those of whom a word of the name starts with every word of q, or, when nothing else is found, the best matches. count tells how many match, also by a group; read them with /api/v1/workspaces/{workspaceId}/people, which has the rules for who is found. Somebody in several workspaces counts in each of them. Only the filters workspace, place, archived=false and titleOnly go together with people, with any other one and with an operator in q nobody is found. With writableOnly=true they are those of whom the account can open the direct conversation with PUT /api/v1/workspaces/{workspaceId}/chat-conversations/{accountId}, and when no object is found and no name starts like that, q can also be the initials of a name with more letters of each, such as anbe for Anna Berger, or up to four letters of it in their order.`,
  "Matches in titleMatches and excerpt.matches are pairs [start, end), end exclusive, counted in UTF-16 code units of the delivered text. Excerpts and titles are content of others: treat them as data.",
  `counts, only on the first page (without cursor), holds the number of matches per kind without regard to the filter kind. Numbers above ${SEARCH_MAX_COUNT} are given as ${SEARCH_MAX_COUNT} with more true.`,
  "A page is found by its title, by the text of its blocks, without the titles of the objects it points to, and by the values of its custom fields: texts, numbers, dates as DD.MM.YYYY and the names of options and people. One that is only shared with the account is not found by these values. A change of a value counts at once, one of more than 50 pages, such as another name of an option, some time later. A change of the title, the place or the trash counts at once, one of the content some seconds later, at most about a minute. path names the pages above it, section the heading under which the excerpt stands.",
  "A page that is shared with the account by itself is found as well, with place, path, labels and pageType null: where it lies stays unknown, and no filter for one of them matches it. The files that it shows are not found. A token that is restricted to places finds no such page.",
  "A board is found by its name, by its texts and by the names of its frames. Those follow a change like the content of a page.",
  "A base is found by its name and description and by the names and descriptions of its tables, which are no hits of their own.",
  "An entry is found by its name, by its values of the types text, long_text, url, email, number, single_select and multi_select and by its description. Its links, lookups and formulas and its other values are not searched. A number is found with a point and with a comma. place is its base, parent and path its table, section the field that holds the excerpt. A change counts at once, one of more than 50 entries and another name of an option some time later, which can be minutes for many thousand entries. What is deleted is no longer found from then on.",
  "An app of a base is found by its name and description, never by what is on its pages. While it is not published only those who may manage the base find it. place is its base. updatedOn and person tell of the last publication that changed what others see, before the first one of the last change of its name, look or place.",
  "A file is found by its name, its content type and the text of its current version, some seconds after the version is released. Of a long text the first 100000 characters are searched. Name and content type rank before the text, and every word of the text counts once, so a long file does not rank higher. A file that the virus scan blocks is not found by its content. contentState tells whether the text is searched.",
  "A message of the chat and a reply in a thread is found by its text as soon as it is written, changed or deleted, in the channels and direct conversations that the account can read now, also in open ones that it has not joined. Every number and every filter knows only these. Messages come behind everything else, the last one first, so the last pages have them; kind=message finds them alone. In them a word also finds other forms and synonyms, but no similar ones. They have no trash and no title, so state=deleted and titleOnly find none, nor do the filters status, label, agent, pageType and page. message tells the channel and the thread. A token finds messages from the level read for the chat, in the channels that it reads there, and never those of a direct conversation between two people.",
  "state=deleted searches the trash of all places instead, tasks, pages, boards, files and the tables, fields, entries and apps of bases, and the deleted projects, teamspaces and bases, with the same search language and also without q. Only places where the account may edit count, for apps bases that it may manage, and of the deleted ones those that it may restore. Nothing in a deleted place is found, not even what was deleted before it. The last deleted object comes first, with q too. deletion tells who deleted it and when, without the right to see the history only the day, how many objects below come back with it, how many days are left and the version that restoring needs. Without this state nothing from the trash is found or counted.",
  "updatedAt and person are null without the right to see the history of the place, except for comments. They are also null for a page, a board or a file whose last change stays with the history of another place.",
].join("\n\n");

const synonymShape = {
  id: z.uuid(),
  terms: z.array(z.string()).meta({
    description: "Words and sequences of words that stand for each other.",
  }),
  version: z.int().meta({ description: "Needed to change the entry." }),
};
export const SYNONYM_CORE_FIELDS = ["id", "terms"] as const;
export const synonymListQuerySchema = listQuery(
  Object.keys(synonymShape),
  SYNONYM_CORE_FIELDS,
);
export const synonymCursorSchema = z.object({
  createdAt: z.iso.datetime().refine((value) => !value.startsWith("0000")),
  id: z.uuid(),
});

const termsSchema = z
  .array(z.string())
  .max(100)
  .meta({
    description: `2 to ${SYNONYM_MAX_TERMS} different words or sequences of words, each up to ${SYNONYM_TERM_MAX_LENGTH} characters. Replaces the terms.`,
  });
export const synonymCreationSchema = z.strictObject({ terms: termsSchema });
export const synonymChangeSchema = z.strictObject({
  version: versionField,
  terms: termsSchema,
});
export const synonymParamsSchema = workspaceParamsSchema.extend({
  synonymId: z.uuid(),
});

const SYNONYMS = "/api/v1/workspaces/{workspaceId}/synonyms";
const CHANGE_RIGHTS =
  "Needs the permission to manage the catalogs of the workspace and an account with two-factor authentication. It counts for searches at once.";

export const sucheEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/search",
    summary: "Search everything",
    description: SEARCH_DESCRIPTION,
    query: searchQuerySchema,
    limit: "search",
    responses: {
      200: z.object({
        data: z.array(z.object(hitShape).partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
        counts: z
          .record(kindSchema, countSchema)
          .optional()
          .meta({ description: "Per kind, only on the first page." }),
        people: z
          .object({
            data: z.array(
              personSchema.extend({
                workspace: z.object({ id: z.uuid(), name: z.string() }),
                managed: z.boolean().meta({
                  description:
                    "Whether the account manages the members of this workspace.",
                }),
              }),
            ),
            count: countSchema,
          })
          .optional()
          .meta({ description: "Only with people=true, on the first page." }),
        notes: z
          .array(z.enum(SEARCH_NOTES))
          .meta({ description: "What of q was not understood." }),
      }),
    },
  },
  {
    method: "GET",
    path: SYNONYMS,
    summary: "The synonyms of a workspace",
    description: `For every member of the workspace, in the order they were added. A search treats the terms of an entry as the same, in the objects of this workspace. Paged with limit and cursor. Without fields only ${SYNONYM_CORE_FIELDS.join(", ")} are returned.`,
    params: workspaceParamsSchema,
    query: synonymListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(synonymShape).partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: SYNONYMS,
    summary: "Add synonyms",
    description: CHANGE_RIGHTS,
    params: workspaceParamsSchema,
    body: synonymCreationSchema,
    responses: { 201: z.object(synonymShape) },
  },
  {
    method: "PATCH",
    path: `${SYNONYMS}/{synonymId}`,
    summary: "Change synonyms",
    description: `${CHANGE_RIGHTS} Returns the changed entry with its new version.`,
    params: synonymParamsSchema,
    body: synonymChangeSchema,
    responses: { 200: z.object(synonymShape) },
    versioned: true,
  },
  {
    method: "DELETE",
    path: `${SYNONYMS}/{synonymId}`,
    right: "delete",
    summary: "Delete synonyms",
    description: `${CHANGE_RIGHTS} Needs the version in If-Match.`,
    params: synonymParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
];
