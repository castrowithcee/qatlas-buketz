import { z } from "zod";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { workspaceParamsSchema } from "./zugriff";

/** Who has access to what in a workspace: by person, by place, from outside and through public links. */

const count = z.int().min(0);
const named = z.object({ id: z.uuid(), name: z.string() });
const placeKind = z.enum(["project", "teamspace", "base"]);
const inPlace = named.extend({ kind: placeKind });
const locked = z.boolean().meta({
  description: "A locked account keeps its access, but cannot sign in.",
});
const external = z
  .boolean()
  .meta({ description: "Whether the account is a guest of the workspace." });

const waySchema = z.object({
  kind: z.enum(["direct", "group", "lead", "owner"]).meta({
    description:
      "direct: a role or share of its own. group: through a group. lead: as lead of the group that is responsible for the place. owner: as an owner of the workspace.",
  }),
  group: named.nullable(),
  role: z.string().meta({
    description: "Name of the role, for an app its level: view or edit.",
  }),
});
const accessShape = {
  role: z.string().meta({
    description:
      "The strongest one: the name of a role for display, for an app its level view or edit.",
  }),
  via: z
    .array(waySchema)
    .meta({ description: "The ways that give this role." }),
  besides: z
    .array(waySchema)
    .meta({ description: "All other ways, the strongest first." }),
};

const personShape = {
  kind: z.literal("account"),
  id: z.uuid().meta({ description: "Id of the account." }),
  name: z.string(),
  email: z
    .string()
    .nullable()
    .meta({ description: "Always null for a token." }),
  role: z.string().meta({
    description:
      "Name of the role in the workspace, for display. Empty for an agent.",
  }),
  agent: z.boolean().meta({
    description:
      "Whether it is no person but an agent of the workspace. They come after the members.",
  }),
  external,
  locked,
  groups: z.array(named).meta({ description: "The groups it is in." }),
  placeCount: count.meta({
    description: "Projects, teamspaces and bases it has access to.",
  }),
  appCount: count.meta({
    description: "Published apps to which it has access without the base.",
  }),
  pageCount: count.meta({
    description: "Pages that are shared with it on their own.",
  }),
};
const personSchema = z.object(personShape);
export const ACCESS_PERSON_FIELDS = Object.keys(personShape);
export const ACCESS_PERSON_CORE_FIELDS = [
  "id",
  "name",
  "role",
  "placeCount",
  "appCount",
  "pageCount",
] as const;

const externalSchema = z.object({
  ...personShape,
  kind: z.enum(["account", "invitation"]),
  id: z.uuid().meta({ description: "Id of the account or invitation." }),
  name: z.string().nullable().meta({
    description: "Null for an invitation without one.",
  }),
  role: z.string().nullable().meta({
    description:
      "Name of the role in the workspace, that the invitation gives or the guest has.",
  }),
  expiresAt: z.iso.datetime({ offset: true }).meta({
    description: "Of an invitation.",
  }),
});
export const ACCESS_EXTERNAL_FIELDS = Object.keys(externalSchema.shape);
export const ACCESS_EXTERNAL_CORE_FIELDS = [
  "kind",
  "id",
  "name",
  "role",
  "expiresAt",
  "placeCount",
  "appCount",
  "pageCount",
] as const;

const accessOfPersonSchema = z.object({
  kind: z.enum([...placeKind.options, "app", "page"]),
  id: z.uuid(),
  name: z.string(),
  archived: z.boolean(),
  place: inPlace.nullable().meta({
    description: "The base of an app and the place of a page, otherwise null.",
  }),
  subpages: z.boolean().nullable().meta({
    description:
      "Whether a page is shared with everything below it, null for all others.",
  }),
  ...accessShape,
});
export const ACCESS_OF_PERSON_FIELDS = Object.keys(accessOfPersonSchema.shape);
export const ACCESS_OF_PERSON_CORE_FIELDS = [
  "kind",
  "id",
  "name",
  "role",
  "via",
] as const;

const placeSchema = z.object({
  kind: z.enum([...placeKind.options, "app"]),
  id: z.uuid(),
  name: z.string(),
  archived: z.boolean(),
  base: named.nullable().meta({ description: "Of an app." }),
  personCount: count.meta({
    description:
      "Everybody with access, guests included. For an app only those who have it without the base.",
  }),
  guestCount: count,
  agentCount: count.meta({
    description:
      "Agents of the workspace with access, which personCount leaves out.",
  }),
  public: z.boolean().meta({
    description:
      "Whether everybody can open the teamspace or the app itself, without an account.",
  }),
  canManage: z.boolean().meta({
    description:
      "Whether the caller can change who has access. Always false for a token.",
  }),
});
export const ACCESS_PLACE_FIELDS = Object.keys(placeSchema.shape);
export const ACCESS_PLACE_CORE_FIELDS = [
  "kind",
  "id",
  "name",
  "personCount",
  "guestCount",
  "public",
] as const;

const accessToPlaceSchema = z.object({
  id: z.uuid().meta({ description: "Id of the account." }),
  name: z.string(),
  external,
  locked,
  agent: z.boolean().meta({
    description:
      "Whether it is no person but an agent of the workspace. They come after all people.",
  }),
  ...accessShape,
});
export const ACCESS_TO_PLACE_FIELDS = Object.keys(accessToPlaceSchema.shape);
export const ACCESS_TO_PLACE_CORE_FIELDS = [
  "id",
  "name",
  "role",
  "via",
] as const;
const placeGroupsSchema = z.array(
  named.extend({
    role: accessShape.role,
    responsible: z.boolean().meta({
      description: "Whether its leads manage the place.",
    }),
    memberCount: count,
  }),
);

const linkSchema = z.object({
  id: z
    .uuid()
    .meta({ description: "Of the link, for an app that of the app." }),
  kind: z.enum(["page", "teamspace", "app", "board"]),
  targetId: z
    .uuid()
    .meta({ description: "The page, teamspace, app or board." }),
  name: z.string(),
  place: inPlace.meta({
    description:
      "Where it lies, the teamspace itself for one that is public as a whole.",
  }),
  pageCount: count.nullable().meta({ description: "Of a teamspace." }),
  createdOn: z.iso.date().meta({ description: "Day in UTC." }),
  expiresAt: z.iso.datetime({ offset: true }).nullable().meta({
    description: "Of a guest link of a board, otherwise null.",
  }),
  mayDraw: z.boolean().nullable().meta({
    description: "Of a guest link of a board, otherwise null.",
  }),
  path: z.string().nullable().meta({
    description:
      "The address without the host. Only for a person who manages the place, never for a token, and always null for a guest link of a board.",
  }),
});
export const ACCESS_LINK_FIELDS = Object.keys(linkSchema.shape);
export const ACCESS_LINK_CORE_FIELDS = [
  "id",
  "kind",
  "targetId",
  "name",
  "createdOn",
] as const;

export const accessPersonParamsSchema = workspaceParamsSchema.extend({
  accountId: z.uuid(),
});
export const accessPlaceParamsSchema = workspaceParamsSchema.extend({
  placeId: z.uuid().meta({
    description: "A project, teamspace, base or app of the list of the places.",
  }),
});
export const accessCursorSchema = z.object({
  rank: z.int32(),
  name: z.string(),
  id: z.uuid(),
});

const search = (what: string) => ({
  q: z
    .string()
    .max(200)
    .refine((value) => !value.includes("\0"), "Expected text.")
    .optional()
    .meta({ description: `Only those with this in ${what}, in any case.` }),
});
const BY_PERSON = "their name or, unless a token asks, their address of e-mail";
export const accessPersonListQuerySchema = listQuery(
  ACCESS_PERSON_FIELDS,
  ACCESS_PERSON_CORE_FIELDS,
).extend(search(BY_PERSON));
export const accessExternalListQuerySchema = listQuery(
  ACCESS_EXTERNAL_FIELDS,
  ACCESS_EXTERNAL_CORE_FIELDS,
).extend(search(BY_PERSON));
export const accessOfPersonQuerySchema = listQuery(
  ACCESS_OF_PERSON_FIELDS,
  ACCESS_OF_PERSON_CORE_FIELDS,
);
export const accessPlaceListQuerySchema = listQuery(
  ACCESS_PLACE_FIELDS,
  ACCESS_PLACE_CORE_FIELDS,
).extend(search("their name"));
export const accessToPlaceQuerySchema = listQuery(
  ACCESS_TO_PLACE_FIELDS,
  ACCESS_TO_PLACE_CORE_FIELDS,
);
export const accessLinkListQuerySchema = listQuery(
  ACCESS_LINK_FIELDS,
  ACCESS_LINK_CORE_FIELDS,
).extend(search("the name of what they open"));

const list = <S extends z.ZodRawShape, M extends z.ZodRawShape>(
  entry: z.ZodObject<S>,
  more: M,
) =>
  z.object({
    data: z.array(entry.partial()),
    nextCursor: z.string().nullable().meta({
      description: "Cursor of the next page, null on the last page.",
    }),
    ...more,
  });
const total = count.meta({ description: "How many match, on all pages." });
const hidesPlaces = z.boolean().meta({
  description:
    "Whether the team has places that the caller does not see. They are missing here, the same for every entry, and no entry tells whether one of them would belong to it.",
});

const ACCESS = "/api/v1/workspaces/{workspaceId}/access";
const NEEDS =
  "Needs the permission to manage members and an account with two-factor authentication. A token that is restricted to single places gets nothing. Personal areas and what is in them are left out without a word.";
const PAGED = "Paged with limit and cursor.";

export const zugriffsuebersichtEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: `${ACCESS}/people`,
    summary: "The members of a workspace and to how much they have access",
    description: `${NEEDS} Counts only what the caller sees. Sorted by name. ${PAGED}`,
    params: workspaceParamsSchema,
    query: accessPersonListQuerySchema,
    responses: {
      200: list(personSchema, {
        total,
        agents: count.meta({
          description:
            "Agents of the workspace that match the search, not among total.",
        }),
        hidesPlaces,
      }),
    },
  },
  {
    method: "GET",
    path: `${ACCESS}/people/{accountId}`,
    summary: "What a member has access to, and through what",
    description: `${NEEDS} Projects, teamspaces, bases, apps with access without the base and pages that are shared on their own, in this order and each by name. ${PAGED}`,
    params: accessPersonParamsSchema,
    query: accessOfPersonQuerySchema,
    responses: {
      200: list(accessOfPersonSchema, { person: personSchema, hidesPlaces }),
    },
  },
  {
    method: "GET",
    path: `${ACCESS}/places`,
    summary: "The places of a workspace and how many have access to them",
    description: `${NEEDS} Projects, teamspaces, bases and then published apps to which somebody has access without the base, each by name. ${PAGED}`,
    params: workspaceParamsSchema,
    query: accessPlaceListQuerySchema,
    responses: {
      200: list(placeSchema, {
        total,
        hiddenPlaces: count.meta({
          description:
            "Places of the team that the caller does not see. The same whatever is searched for.",
        }),
      }),
    },
  },
  {
    method: "GET",
    path: `${ACCESS}/places/{placeId}`,
    summary: "Who has access to a place, and through what",
    description: `${NEEDS} The strongest role first, then by name. Every page also carries the groups with a role there. ${PAGED}`,
    params: accessPlaceParamsSchema,
    query: accessToPlaceQuerySchema,
    responses: {
      200: list(accessToPlaceSchema, {
        place: placeSchema,
        groups: placeGroupsSchema,
      }),
    },
  },
  {
    method: "GET",
    path: `${ACCESS}/externals`,
    summary: "The guests of a workspace and the open invitations",
    description: `${NEEDS} Guests by name, followed by invitations that are neither accepted nor expired, whatever role they give. The access of a guest is under people. ${PAGED}`,
    params: workspaceParamsSchema,
    query: accessExternalListQuerySchema,
    responses: {
      200: list(externalSchema, {
        total: count.meta({
          description: "How many guests match, on all pages.",
        }),
        invitations: count.meta({
          description: "How many open invitations match, on all pages.",
        }),
        hidesPlaces,
      }),
    },
  },
  {
    method: "GET",
    path: `${ACCESS}/public-links`,
    summary: "The public links of a workspace that open something right now",
    description: `${NEEDS} Published pages and teamspaces, public apps and unexpired guest links of boards, by name. Links that rest because the workspace allows none are missing. ${PAGED}`,
    params: workspaceParamsSchema,
    query: accessLinkListQuerySchema,
    responses: { 200: list(linkSchema, { total, hidesPlaces }) },
  },
];
