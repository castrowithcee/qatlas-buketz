import type { PoolClient } from "pg";
import { selectManaged } from "@/lib/apps/access";
import type { Actor } from "@/lib/auth/actor";
import { deniedFor } from "@/lib/bases/history-shared";
import { fixedMembers, selectChannel } from "@/lib/chat/shared";
import { groupAdministrationDenied } from "@/lib/groups/shared";
import type { MentionPlace } from "@/lib/notifications/mentions";
import { seesObject } from "@/lib/notifications/watch";
import {
  clientHasPlacePermission,
  clientHasWorkspacePermission,
  clientWorkspaceAdministrationDenied,
} from "@/lib/permissions";
import { projectPeopleSql } from "@/lib/projects/overview-choices";
import { selectManagedPage } from "@/lib/shares/shared";
import { namedInTasksSql } from "@/lib/tasks/mine";
import type { PeopleAt, PeopleScope } from "./rules";

/**
 * Who can be chosen where. A scope the actor may not use is as good as one of something that does not
 * exist: both give null.
 */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Pool = {
  /** Whose groups are shown and searched. */
  workspaceIds: string[];
  /** SQL that selects account ids as "id". */
  accounts: string;
  /**
   * SQL that tells whether the account "o.id" really counts. Asked only for those about to be shown, so
   * that no choice asks for the right of everybody: "accounts" is SQL that selects ids in their order, and
   * "max" is SQL for how many of them are needed, for a check that takes them all at once.
   */
  check?: (accounts: string, max: string) => string;
  /** all: seen by the actor in this place. typed: only the one address that it typed whole. */
  email: "none" | "typed" | "all";
  /** Also accounts that are locked: what is chosen by exists already. */
  withLocked?: true;
  /** Also found by a short form of the name, see matchSql. */
  short?: true;
  /** Also agents of the workspace: only to name what is shown anyway, never to choose or find one. */
  withAgents?: true;
};

/** Adds a value to those of the query and gives its parameter. */
export type Arg = (value: unknown) => string;
type Client = PoolClient;
type Place = { id: string; workspaceId: string };

const unique = (values: string[]) => [...new Set(values)];

async function select<T extends object>(
  client: Client,
  text: string,
  values: unknown[],
): Promise<T[]> {
  return (await client.query<T>(text, values)).rows;
}

/** Whoever has the permission in one of the places, which the actor has to see. */
export function holders(
  places: Place[],
  permission: "project.view" | "project.edit",
  arg: Arg,
): Pool {
  const ids = `${arg(places.map(({ id }) => id))}::uuid[]`;
  return {
    workspaceIds: unique(places.map(({ workspaceId }) => workspaceId)),
    accounts: `SELECT app.place_candidates(${ids}, '${permission}') AS id`,
    check: (accounts, max) =>
      `o.id IN (SELECT app.first_holders_where_seen(ARRAY(${accounts}), ${ids}, '${permission}', ${max}))`,
    email: "none",
  };
}

/** Of these ids the places that the actor sees. */
export const seenPlaces = (client: Client, ids: string[]) =>
  select<Place>(
    client,
    `SELECT id, workspace_id AS "workspaceId" FROM place WHERE id = ANY ($1::uuid[])`,
    [ids],
  );

async function placesAt(client: Client, at: PeopleAt): Promise<Place[]> {
  if ("placeIds" in at) {
    return seenPlaces(
      client,
      at.placeIds.filter((id) => UUID.test(id)),
    );
  }
  if (!UUID.test(at.projectId) || !UUID.test(at.taskId)) return [];
  // As in getTaskView: a project that only shows the task gives nobody a right to it.
  const [found] = await select<{ places: string[] }>(
    client,
    `SELECT CASE WHEN tp.grants THEN ARRAY[tp.project_id]
                 ELSE ARRAY(SELECT o.project_id FROM task_project o
                             WHERE o.task_id = tp.task_id AND o.grants) END AS places
       FROM task_project tp WHERE tp.task_id = $1 AND tp.project_id = $2`,
    [at.taskId, at.projectId],
  );
  return found ? seenPlaces(client, found.places) : [];
}

/** The places whose people the database takes for mentionable at the object, see app.mentionable_accounts. */
const MENTION_PLACES: Record<
  Exclude<MentionPlace["kind"], "chat_channel">,
  string
> = {
  task: `SELECT tp.project_id AS id FROM task_project tp JOIN task t ON t.id = tp.task_id
          WHERE tp.task_id = $1 AND tp.grants AND t.deleted_at IS NULL`,
  page: "SELECT place_id AS id FROM page WHERE id = $1",
  project: "SELECT $1::uuid AS id",
  base_entry: "SELECT base_id AS id FROM base_entry WHERE id = $1",
};

/**
 * Everybody in the workspace that the actor may know of: a member all of them, a guest only who has access
 * to a place that it sees. So does a token that is restricted to places. Null for whoever is not in it.
 */
export async function knownIn(
  client: Client,
  actor: Actor,
  workspaceId: string,
  arg: Arg,
): Promise<Pool | null> {
  if (!UUID.test(workspaceId)) return null;
  const [known] = await select<{ some: boolean; all: boolean }>(
    client,
    `SELECT app.is_workspace_member($1) AS some,
            app.is_full_member($1, $2) AND app.token_covers_workspace($1) AS "all"`,
    [workspaceId, actor.accountId],
  );
  if (!known!.some) return null;
  if (known!.all) {
    return {
      workspaceIds: [workspaceId],
      accounts: everybody(workspaceId, arg),
      email: (await seesAddresses(client, actor, workspaceId)) ? "all" : "none",
    };
  }
  const places = await select<Place>(
    client,
    `SELECT id, workspace_id AS "workspaceId" FROM place WHERE workspace_id = $1`,
    [workspaceId],
  );
  return {
    ...holders(places, "project.view", arg),
    workspaceIds: [workspaceId],
  };
}

const everybody = (workspaceId: string, arg: Arg) =>
  `SELECT app.workspace_accounts(${arg(workspaceId)}::uuid) AS id`;

/** Whom the actor can write a direct message in the workspace, never for a token. Nobody for whoever is not in it. */
export const writableIn = (
  actor: Actor,
  workspaceId: string,
  arg: Arg,
): Pool | null =>
  actor.tokenId === undefined
    ? {
        workspaceIds: [workspaceId],
        accounts: `SELECT app.direct_chat_people(${arg(workspaceId)}::uuid) AS id`,
        email: "none",
      }
    : null;

/** Whoever manages the members sees their addresses, in person and with a confirmed TOTP. */
export const seesAddresses = async (
  client: Client,
  actor: Actor,
  workspaceId: string,
): Promise<boolean> =>
  actor.tokenId === undefined &&
  (await clientWorkspaceAdministrationDenied(
    client,
    actor,
    workspaceId,
    "members.manage",
  )) === null;

/**
 * Those of knownIn who get something here. These lists have always taken a whole address, so a member finds
 * another one by it and then sees it.
 */
async function newcomers(
  client: Client,
  actor: Actor,
  workspaceId: string,
  arg: Arg,
  /** SQL that selects those who have it already. */
  present?: string,
): Promise<Pool | null> {
  const pool = await knownIn(client, actor, workspaceId, arg);
  if (!pool) return null;
  if (present) pool.accounts = `(${pool.accounts}) EXCEPT (${present})`;
  // Only the pool of a guest and of a restricted token has a check.
  if (pool.email === "none" && !pool.check && actor.tokenId === undefined) {
    pool.email = "typed";
  }
  return pool;
}

const workspaceOf = async (
  client: Client,
  table: "place" | "account_group" | "base_app" | "chat_channel",
  id: string,
) =>
  (
    await select<{ workspaceId: string }>(
      client,
      `SELECT workspace_id AS "workspaceId" FROM ${table} WHERE id = $1`,
      [id],
    )
  )[0]?.workspaceId;

/** Who can be on the list of the page or base, given as the arguments of the functions of the database. */
const editors = (of: string) =>
  ({
    accounts: `SELECT app.editor_candidates(${of}) AS id`,
    check: () => `app.edits_page_or_base(o.id, ${of})`,
    email: "none",
  }) satisfies Partial<Pool>;

/** Who can be chosen in the scope, null when the actor may not choose there. */
export async function resolveScope(
  client: Client,
  actor: Actor,
  scope: PeopleScope,
  arg: Arg,
): Promise<Pool | null> {
  const { kind, ...rest } = scope;
  const ids = Object.values(rest).filter((value) => typeof value === "string");
  if (!ids.every((id) => UUID.test(id))) return null;
  const isPerson = actor.tokenId === undefined;

  switch (scope.kind) {
    case "viewers":
    case "assignees": {
      const places = await placesAt(client, scope.at);
      return places.length > 0
        ? holders(
            places,
            kind === "viewers" ? "project.view" : "project.edit",
            arg,
          )
        : null;
    }
    case "mentionable": {
      const { kind: object, id } = scope.at;
      if (!UUID.test(id) || !(await seesObject(client, object, id))) {
        return null;
      }
      if (object === "chat_channel") {
        if (!isPerson) return null;
        return {
          workspaceIds: [(await workspaceOf(client, "chat_channel", id))!],
          accounts: `SELECT app.mentionable_in_chat(${arg(id)}::uuid) AS id`,
          email: "none",
        };
      }
      const at = await select<{ id: string }>(client, MENTION_PLACES[object], [
        id,
      ]);
      const places = await seenPlaces(
        client,
        at.map((place) => place.id),
      );
      return holders(places, "project.view", arg);
    }
    case "project_lead": {
      const { projectId } = scope;
      if (
        !(await clientHasPlacePermission(
          client,
          "project",
          projectId,
          "project.view",
        ))
      ) {
        return null;
      }
      return {
        workspaceIds: [(await workspaceOf(client, "place", projectId))!],
        accounts: `SELECT app.project_member_accounts(${arg(projectId)}::uuid) AS id`,
        email: "none",
      };
    }
    case "project_filter": {
      const { workspaceId } = scope;
      if (!(await isMember(client, workspaceId))) return null;
      return {
        workspaceIds: [workspaceId],
        accounts: projectPeopleSql(`${arg(workspaceId)}::uuid`),
        email: "none",
      };
    }
    case "my_tasks_filter": {
      const { workspaceId } = scope;
      if (!(await isMember(client, workspaceId))) return null;
      const projects = await select<{ id: string }>(
        client,
        "SELECT id FROM project WHERE workspace_id = $1 AND archived_at IS NULL",
        [workspaceId],
      );
      return {
        workspaceIds: [workspaceId],
        accounts: namedInTasksSql(
          arg(projects.map(({ id }) => id)),
          `${arg(actor.accountId)}::uuid`,
        ),
        email: "none",
        withLocked: true,
      };
    }
    case "search_filter":
      return holders(
        await select<Place>(
          client,
          `SELECT id, workspace_id AS "workspaceId" FROM place`,
          [],
        ),
        "project.view",
        arg,
      );
    case "base_history": {
      const { baseId } = scope;
      if (await deniedFor(client, baseId)) return null;
      return {
        workspaceIds: [(await workspaceOf(client, "place", baseId))!],
        // As in getBaseHistoryChoices for the agents, here those who acted in person.
        accounts: `SELECT x.created_by AS id FROM base_history_line x
                    WHERE x.base_id = ${arg(baseId)}::uuid AND x.automation_id IS NULL
                      AND x.token_name IS NULL AND x.created_by_token IS NULL AND x.created_by IS NOT NULL
                      AND EXISTS (SELECT 1 FROM base_history_part p WHERE p.line_id = x.id AND p.changes > 0)`,
        email: "none",
        withLocked: true,
      };
    }
    case "place_access": {
      const { placeId } = scope;
      const [place] = await select<{ workspaceId: string; may: boolean }>(
        client,
        `SELECT workspace_id AS "workspaceId", app.has_place_permission(id, 'project.manage')
                -- A token never invites into a personal area.
                AND ($2::boolean OR (kind <> 'personal' AND area_id IS NULL)) AS may
           FROM place WHERE id = $1`,
        [placeId, isPerson],
      );
      if (!place?.may) return null;
      const id = `${arg(placeId)}::uuid`;
      return newcomers(
        client,
        actor,
        place.workspaceId,
        arg,
        `SELECT user_id FROM place_member WHERE place_id = ${id} UNION SELECT app.area_owner(${id})`,
      );
    }
    case "page_share": {
      const page = await selectManagedPage(client, actor, scope.pageId);
      if (page.status !== "ok") return null;
      return newcomers(
        client,
        actor,
        page.workspaceId,
        arg,
        `SELECT user_id FROM page_share WHERE page_id = ${arg(page.id)}::uuid AND user_id IS NOT NULL
         UNION SELECT ${arg(actor.accountId)}::uuid`,
      );
    }
    case "page_editors": {
      const page = await selectManagedPage(client, actor, scope.pageId);
      if (page.status !== "ok") return null;
      return {
        workspaceIds: [page.workspaceId],
        ...editors(`${arg(page.id)}::uuid, NULL::uuid`),
      };
    }
    case "base_editors": {
      const { baseId } = scope;
      if (
        !isPerson ||
        !(await clientHasPlacePermission(
          client,
          "base",
          baseId,
          "project.manage",
        ))
      ) {
        return null;
      }
      return {
        workspaceIds: [(await workspaceOf(client, "place", baseId))!],
        ...editors(`NULL::uuid, ${arg(baseId)}::uuid`),
      };
    }
    case "group_member":
    case "group_lead": {
      const { groupId } = scope;
      const workspaceId = await workspaceOf(client, "account_group", groupId);
      if (
        !workspaceId ||
        (await groupAdministrationDenied(client, actor, workspaceId))
      ) {
        return null;
      }
      const id = `${arg(groupId)}::uuid`;
      const members = `SELECT user_id AS id FROM account_group_member WHERE group_id = ${id}`;
      return {
        workspaceIds: [workspaceId],
        accounts:
          kind === "group_lead"
            ? `${members} AND NOT lead`
            : `(${everybody(workspaceId, arg)}) EXCEPT (${members})`,
        email: "all",
      };
    }
    case "app_access": {
      const app = await selectManaged(client, actor, scope.baseId, scope.appId);
      if (app.status !== "ok") return null;
      return newcomers(
        client,
        actor,
        app.workspaceId,
        arg,
        `SELECT user_id FROM base_app_access WHERE app_id = ${arg(app.id)}::uuid AND user_id IS NOT NULL`,
      );
    }
    case "app_eyes": {
      const workspaceId = await workspaceOf(client, "base_app", scope.appId);
      return workspaceId
        ? {
            workspaceIds: [workspaceId],
            accounts: `SELECT id FROM app.app_people(${arg(scope.appId)}::uuid)`,
            email: "none",
          }
        : null;
    }
    case "handover": {
      const { workspaceId } = scope;
      if (
        !isPerson ||
        !(await clientHasWorkspacePermission(
          client,
          workspaceId,
          "personal.use",
        ))
      ) {
        return null;
      }
      return newcomers(client, actor, workspaceId, arg);
    }
    case "agent_responsible": {
      const { workspaceId } = scope;
      // Whoever manages the agents of the workspace, which is the same right as for its members.
      if (!(await seesAddresses(client, actor, workspaceId))) return null;
      return {
        workspaceIds: [workspaceId],
        accounts: everybody(workspaceId, arg),
        email: "all",
      };
    }
    case "chat_channel": {
      const { workspaceId, channelId } = scope;
      const channel =
        isPerson && (await selectChannel(client, workspaceId, channelId));
      if (!channel || fixedMembers(channel)) return null;
      const [own] = await select<{ full: boolean }>(
        client,
        "SELECT app.is_full_member($1, $2) AS full",
        [workspaceId, actor.accountId],
      );
      const may =
        channel.kind === "private" ? channel.canManage : channel.joined;
      // Never for a guest, also one who manages the channel: it does not learn of the others.
      if (!may || !own!.full) return null;
      return {
        workspaceIds: [workspaceId],
        accounts: `(${everybody(workspaceId, arg)}) EXCEPT
                   (SELECT user_id FROM chat_channel_member WHERE channel_id = ${arg(channelId)}::uuid)`,
        email: "none",
      };
    }
    case "chat_direct": {
      const { workspaceId } = scope;
      if (!(await isMember(client, workspaceId))) return null;
      const pool = writableIn(actor, workspaceId, arg);
      return pool && { ...pool, short: true };
    }
    case "inspection": {
      const { workspaceId } = scope;
      const [right] = await select<{ may: boolean }>(
        client,
        "SELECT $1::uuid IN (SELECT app.workspaces_to_inspect()) AS may",
        [workspaceId],
      );
      if (!right!.may) return null;
      return {
        workspaceIds: [workspaceId],
        accounts: `(${everybody(workspaceId, arg)}) EXCEPT (SELECT ${arg(actor.accountId)}::uuid)`,
        email: "none",
        // Above all the area of somebody who does not come back.
        withLocked: true,
      };
    }
  }
}

const isMember = async (client: Client, workspaceId: string) =>
  (
    await select<{ allowed: boolean }>(
      client,
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    )
  )[0]!.allowed;
