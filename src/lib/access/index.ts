import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { appAddressPath, publicSharePath } from "@/lib/auth/routes";
import { withActingAccount } from "@/lib/db";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
  type TeamPlaceKind,
} from "@/lib/permissions";

/**
 * Who has access to what in the team of a workspace and through what, for whoever manages its members and has a
 * confirmed TOTP. The database judges it, see app.access_ways, and tells only of places that the actor sees: what is
 * hidden is a number in the list of places and otherwise at most the fact that something is missing. Personal areas
 * and what is in them never appear, not even as that. A guest who has access to nothing the actor may know of
 * therefore looks like one who was only just invited.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One way to have access. lead: leads the group that is responsible for the place. */
export type AccessWay = {
  kind: "direct" | "group" | "lead" | "owner";
  /** Null for direct and owner. */
  group: { id: string; name: string } | null;
  /** Name of the role, for an app its level: view or edit. */
  role: string;
};
type Access = {
  /** The strongest one: the name of a role, for an app its level, view or edit. */
  role: string;
  /** The ways that give this role, never empty. */
  via: AccessWay[];
  /** All other ways, the strongest first. */
  besides: AccessWay[];
};

export type AccessCounts = {
  /** Projects, teamspaces and bases. */
  placeCount: number;
  /** Apps with access of its own to them. */
  appCount: number;
  /** Pages that are shared on their own. */
  pageCount: number;
};
export type AccessPerson = AccessCounts & {
  kind: "account";
  id: string;
  name: string;
  /** Null for a token. */
  email: string | null;
  /** Name of the role in the workspace. */
  role: string;
  external: boolean;
  /** A locked account keeps its access, but cannot sign in. */
  locked: boolean;
  groups: { id: string; name: string }[];
  /** No person but an agent of the workspace: without address and role there. */
  agent: boolean;
};
export type AccessInvitation = {
  kind: "invitation";
  id: string;
  name: string | null;
  /** Null for a token. */
  email: string | null;
  role: string | null;
  expiresAt: string;
};
export type AccessOfPerson = Access & {
  kind: TeamPlaceKind | "app" | "page";
  id: string;
  name: string;
  archived: boolean;
  /** The base of an app and the place of a page, null for a place. */
  place: { kind: TeamPlaceKind; id: string; name: string } | null;
  /** Whether a page is shared with everything below it, null for all others. */
  subpages: boolean | null;
};
export type AccessPlace = {
  kind: TeamPlaceKind | "app";
  id: string;
  name: string;
  archived: boolean;
  /** Of an app. */
  base: { id: string; name: string } | null;
  /** Everybody with access, guests included. For an app only those who have it on their own. */
  personCount: number;
  guestCount: number;
  /** Agents of the workspace with access, not among personCount. */
  agentCount: number;
  /** Whether everybody can open the teamspace or the app itself, without an account. */
  public: boolean;
  /** Whether the actor can change who has access: a person who manages the place. */
  canManage: boolean;
};
export type AccessToPlace = Access & {
  /** The account. */
  id: string;
  name: string;
  external: boolean;
  locked: boolean;
  /** No person but an agent of the workspace. They come after all people. */
  agent: boolean;
};
export type AccessGroup = {
  id: string;
  name: string;
  role: string;
  responsible: boolean;
  memberCount: number;
};
export type AccessLink = {
  /** Of the link, for an app that of the app. */
  id: string;
  kind: "page" | "teamspace" | "app" | "board";
  /** The page, teamspace, app or board. */
  targetId: string;
  name: string;
  /** Where it lies; the teamspace itself for one that is public as a whole. */
  place: { kind: TeamPlaceKind; id: string; name: string };
  /** Of a teamspace. */
  pageCount: number | null;
  /** Calendar date in UTC. */
  createdOn: string;
  /** Of a guest link. */
  expiresAt: string | null;
  mayDraw: boolean | null;
  /**
   * The address without the host. Null for a guest link, for a token and for whoever does not manage the place. It is
   * the secret of a page and a teamspace: never log it.
   */
  path: string | null;
};

/** Sort key of the last entry of a page, for every list here. */
export type AccessCursor = { rank: number; name: string; id: string };
export type AccessPage = { limit: number; after: AccessCursor | null };
export type AccessQuery = AccessPage & {
  /** Part of a name. A person finds members and invitations by part of the address too. */
  search?: string;
};
type Found<T> = {
  status: "ok";
  items: T[];
  /** Where the next page starts; null on the last page. */
  next: AccessCursor | null;
};
type Refused = { status: AdministrationDenied };

/** Runs the read inside the permission, which the database asks for again. */
const reviewing = <T>(
  actor: Actor,
  workspaceId: string,
  read: (client: PoolClient) => Promise<T>,
): Promise<T | Refused> =>
  withActingAccount<T | Refused>(actor, async (client) => {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "members.manage",
    );
    return denied ? { status: denied } : read(client);
  });

type Sorted<T> = T & { sort: AccessCursor };

async function ask<T>(
  client: PoolClient,
  call: string,
  values: unknown[],
): Promise<T> {
  const { rows } = await client.query<{ answer: T }>(
    `SELECT app.${call} AS answer`,
    values,
  );
  return rows[0]!.answer;
}

/** One extra row was asked for: it tells whether another page follows. */
function pageOf<T>(rows: Sorted<T>[], limit: number): Omit<Found<T>, "status"> {
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    items: rows.slice(0, limit).map((row) => {
      const item: T & { sort?: AccessCursor } = { ...row };
      delete item.sort;
      return item;
    }),
    next: last?.sort ?? null,
  };
}
const keyOf = (after: AccessCursor | null) => [
  after?.rank ?? null,
  after?.name ?? null,
  after?.id ?? null,
];
const wanted = (search: string | undefined) => search?.trim() || null;

type People<T> = {
  total: number;
  agents: number;
  invitations: number;
  hidesPlaces: boolean;
  items: Sorted<T>[];
};
const readPeople = <T>(
  client: PoolClient,
  workspaceId: string,
  external: boolean,
  accountId: string | null,
  search: string | undefined,
  rows: number,
  after: AccessCursor | null,
) =>
  ask<People<T>>(client, "read_access_people($1, $2, $3, $4, $5, $6, $7, $8)", [
    workspaceId,
    external,
    accountId,
    wanted(search),
    rows,
    ...keyOf(after),
  ]);

/** The members by name, followed by the agents of the workspace. */
export function listAccessPeople(
  actor: Actor,
  workspaceId: string,
  { limit, after, search }: AccessQuery,
): Promise<
  | (Found<AccessPerson> & {
      /** All members that match the search. */
      total: number;
      /** Agents of the workspace that match it, not among total. */
      agents: number;
      /** Whether the team has places that the actor does not see and that are missing here. The same for everybody. */
      hidesPlaces: boolean;
    })
  | Refused
> {
  return reviewing(actor, workspaceId, async (client) => {
    const { total, agents, hidesPlaces, items } =
      await readPeople<AccessPerson>(
        client,
        workspaceId,
        false,
        null,
        search,
        limit + 1,
        after,
      );
    return {
      status: "ok" as const,
      ...pageOf(items, limit),
      total,
      agents,
      hidesPlaces,
    };
  });
}

/** Guests of the workspace by name, followed by the open invitations by address, whatever role they give. */
export function listAccessExternals(
  actor: Actor,
  workspaceId: string,
  { limit, after, search }: AccessQuery,
): Promise<
  | (Found<AccessPerson | AccessInvitation> & {
      /** Guests that match the search. */
      total: number;
      /** Open invitations that match it. */
      invitations: number;
      hidesPlaces: boolean;
    })
  | Refused
> {
  return reviewing(actor, workspaceId, async (client) => {
    const { items, total, invitations, hidesPlaces } = await readPeople<
      AccessPerson | AccessInvitation
    >(client, workspaceId, true, null, search, limit + 1, after);
    return {
      status: "ok" as const,
      ...pageOf(items, limit),
      total,
      invitations,
      hidesPlaces,
    };
  });
}

/** What a member has access to: projects, teamspaces, bases, apps and shared pages, each by name. */
export function getPersonAccess(
  actor: Actor,
  workspaceId: string,
  accountId: string,
  { limit, after }: AccessPage,
): Promise<
  | (Found<AccessOfPerson> & { person: AccessPerson; hidesPlaces: boolean })
  | Refused
> {
  return reviewing(actor, workspaceId, async (client) => {
    if (!UUID.test(accountId)) return { status: "not_found" as const };
    const { items, hidesPlaces } = await readPeople<AccessPerson>(
      client,
      workspaceId,
      false,
      accountId,
      undefined,
      1,
      null,
    );
    const person = pageOf(items, 1).items[0];
    if (!person) return { status: "not_found" as const };
    const entries = await ask<Sorted<AccessOfPerson>[]>(
      client,
      "read_access_of_person($1, $2, $3, $4, $5, $6)",
      [workspaceId, accountId, limit + 1, ...keyOf(after)],
    );
    return {
      status: "ok" as const,
      person,
      hidesPlaces,
      ...pageOf(entries, limit),
    };
  });
}

type Places = {
  total: number;
  hiddenPlaces: number;
  items: Sorted<AccessPlace>[];
};
const readPlaces = (
  client: PoolClient,
  workspaceId: string,
  objectId: string | null,
  search: string | undefined,
  rows: number,
  after: AccessCursor | null,
) =>
  ask<Places>(client, "read_access_places($1, $2, $3, $4, $5, $6, $7)", [
    workspaceId,
    objectId,
    wanted(search),
    rows,
    ...keyOf(after),
  ]);

/**
 * Projects, teamspaces, bases and then published apps to which somebody has access without a role in their base, or
 * everybody. Each by name.
 */
export function listAccessPlaces(
  actor: Actor,
  workspaceId: string,
  { limit, after, search }: AccessQuery,
): Promise<
  | (Found<AccessPlace> & {
      total: number;
      /** Places of the team that the actor does not see, whatever is searched for. */
      hiddenPlaces: number;
    })
  | Refused
> {
  return reviewing(actor, workspaceId, async (client) => {
    const { total, hiddenPlaces, items } = await readPlaces(
      client,
      workspaceId,
      null,
      search,
      limit + 1,
      after,
    );
    return {
      status: "ok" as const,
      ...pageOf(items, limit),
      total,
      hiddenPlaces,
    };
  });
}

/** Who has access to a place or app of listAccessPlaces, the strongest role first, then by name. */
export function getPlaceAccess(
  actor: Actor,
  workspaceId: string,
  placeId: string,
  { limit, after }: AccessPage,
): Promise<
  | (Found<AccessToPlace> & {
      place: AccessPlace;
      /** Every group with a role there, by name, on every page. */
      groups: AccessGroup[];
    })
  | Refused
> {
  return reviewing(actor, workspaceId, async (client) => {
    if (!UUID.test(placeId)) return { status: "not_found" as const };
    const { items } = await readPlaces(
      client,
      workspaceId,
      placeId,
      undefined,
      1,
      null,
    );
    const place = pageOf(items, 1).items[0];
    if (!place) return { status: "not_found" as const };
    const people = await ask<{
      groups: AccessGroup[];
      items: Sorted<AccessToPlace>[];
    }>(client, "read_access_to_place($1, $2, $3, $4, $5, $6)", [
      workspaceId,
      placeId,
      limit + 1,
      ...keyOf(after),
    ]);
    return {
      status: "ok" as const,
      place,
      groups: people.groups,
      ...pageOf(people.items, limit),
    };
  });
}

type Links = {
  total: number;
  hidesPlaces: boolean;
  items: Sorted<
    Omit<AccessLink, "path"> & { token: string | null; address: string | null }
  >[];
};
const readLinks = (
  client: PoolClient,
  workspaceId: string,
  search: string | undefined,
  rows: number,
  after: AccessCursor | null,
) =>
  ask<Links>(client, "read_access_links($1, $2, $3, $4, $5)", [
    workspaceId,
    wanted(search),
    rows,
    after?.name ?? null,
    after?.id ?? null,
  ]);

/** The public links that open something right now, by name. The same as in getExternalAccess. */
export function listAccessLinks(
  actor: Actor,
  workspaceId: string,
  { limit, after, search }: AccessQuery,
): Promise<
  (Found<AccessLink> & { total: number; hidesPlaces: boolean }) | Refused
> {
  return reviewing(actor, workspaceId, async (client) => {
    const { total, hidesPlaces, items } = await readLinks(
      client,
      workspaceId,
      search,
      limit + 1,
      after,
    );
    const page = pageOf(items, limit);
    return {
      status: "ok" as const,
      items: page.items.map(({ token, address, ...link }) => ({
        ...link,
        path: token
          ? publicSharePath(token)
          : address
            ? appAddressPath(address)
            : null,
      })),
      next: page.next,
      total,
      hidesPlaces,
    };
  });
}

export type AccessTotals = {
  people: number;
  /** With apps, as in the list. */
  places: number;
  hiddenPlaces: number;
  externals: number;
  invitations: number;
  links: number;
};

/** How long the four lists are without a search. */
export function getAccessTotals(
  actor: Actor,
  workspaceId: string,
): Promise<{ status: "ok"; totals: AccessTotals } | Refused> {
  return reviewing(actor, workspaceId, async (client) => {
    const members = await readPeople(
      client,
      workspaceId,
      false,
      null,
      undefined,
      0,
      null,
    );
    const outside = await readPeople(
      client,
      workspaceId,
      true,
      null,
      undefined,
      0,
      null,
    );
    const places = await readPlaces(
      client,
      workspaceId,
      null,
      undefined,
      0,
      null,
    );
    const links = await readLinks(client, workspaceId, undefined, 0, null);
    return {
      status: "ok" as const,
      totals: {
        people: members.total,
        places: places.total,
        hiddenPlaces: places.hiddenPlaces,
        externals: outside.total,
        invitations: outside.invitations,
        links: links.total,
      },
    };
  });
}

/** For these of the members: the numbers of listAccessPeople by account. Whoever has no access is missing. */
export function getMemberAccessCounts(
  actor: Actor,
  workspaceId: string,
  accountIds: string[],
): Promise<
  { status: "ok"; counts: ReadonlyMap<string, AccessCounts> } | Refused
> {
  return reviewing(actor, workspaceId, async (client) => {
    const counts = await ask<Record<string, AccessCounts>>(
      client,
      "read_access_counts($1, $2::uuid[])",
      [workspaceId, accountIds],
    );
    return { status: "ok" as const, counts: new Map(Object.entries(counts)) };
  });
}
