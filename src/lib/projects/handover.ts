import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { normalizeEmail } from "@/lib/auth/email";
import { withActingAccount } from "@/lib/db";
import {
  checkNewResponsibleGroup,
  type NewResponsibleGroup,
  type NewResponsibleGroupRefusal,
} from "@/lib/groups";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import { EXTERNAL_SQL, strongestRoleSql } from "@/lib/places";
import type { PlaceReader } from "@/lib/places/target";
import { selectPlaceShares, type EndingShares } from "@/lib/shares/ending";
import {
  checkManagers,
  HANDOVER_MAX_PROJECTS,
  type ManagerRefusal,
} from "./handover-rules";

/**
 * Handing over own projects to the team, for good: they leave the personal area and are projects of the
 * team like any other. Ids, contents, versions, history, files, comments and members stay. Only the
 * owner of the area may do it, in person. They choose who manages the projects from then on, and keep
 * no access of their own unless they are one of these, in the group or an owner of the workspace.
 *
 * A task that the team has already gives its rights to the members of the project from then on. That
 * takes the right to share it, so without it the task leaves the project and stays with the team.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HandoverChoice = {
  /** Accounts, who get the role of a manager in each of the projects. */
  managerIds: string[];
  /** One of the actor's own groups, as for a new project. */
  responsibleGroup?: NewResponsibleGroup | null;
};

export type RefusedProject =
  | {
      id: string;
      reason:
        /** Not in the workspace, or hidden from the actor. */
        | "not_found"
        /** In no personal area of the actor, or the actor may not use one now. */
        | "forbidden";
    }
  | { id: string; reason: "version_conflict"; currentVersion: number };

export type HandoverRefusal =
  | {
      status:
        /** The actor is no member of the workspace. */
        | "not_found"
        /** For a token. */
        | "forbidden"
        /** None, or more than HANDOVER_MAX_PROJECTS. */
        | "wrong_number";
    }
  /** Which of the projects cannot be handed over. Nothing was changed. */
  | { status: "refused"; projects: RefusedProject[] }
  | ManagerRefusal
  | { status: NewResponsibleGroupRefusal };

type Plan = {
  status: "ok";
  projectIds: string[];
  managerIds: string[];
  group: NewResponsibleGroup | null;
};

const unique = (ids: string[]) => [
  ...new Set(ids.map((id) => id.toLowerCase())),
];

/** The last parameters of the functions app.handover_*, with the values that choiceOf gives. */
const CHOICE = "$1::uuid[], $2::uuid, $3::uuid";
const choiceOf = ({ managerIds, group }: Plan) => [
  managerIds,
  group?.id ?? null,
  group?.roleId ?? null,
];

async function isMember(
  client: PoolClient,
  workspaceId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ member: boolean }>(
    "SELECT app.is_workspace_member($1) AS member",
    [workspaceId],
  );
  return rows[0]!.member;
}

/** What would be handed over to whom, or why it may not be. */
async function selectPlan(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  projects: { id: string; version?: number }[],
  { managerIds, responsibleGroup = null }: HandoverChoice,
): Promise<Plan | HandoverRefusal> {
  if (!(await isMember(client, workspaceId))) return { status: "not_found" };
  if (actor.tokenId !== undefined) return { status: "forbidden" };
  if (projects.length === 0 || projects.length > HANDOVER_MAX_PROJECTS) {
    return { status: "wrong_number" };
  }
  const versions = new Map(
    projects.map(({ id, version }) => [id.toLowerCase(), version]),
  );
  const { rows } = await client.query<{
    id: string;
    version: number;
    allowed: boolean;
  }>(
    `SELECT p.id, p.version, app.may_hand_over(p.id) AS allowed
       FROM project p WHERE p.id = ANY ($1::uuid[]) AND p.workspace_id = $2`,
    [[...versions.keys()].filter((id) => UUID.test(id)), workspaceId],
  );
  const refused: RefusedProject[] = [];
  for (const [id, version] of versions) {
    const found = rows.find((row) => row.id === id);
    if (!found) refused.push({ id, reason: "not_found" });
    else if (!found.allowed) refused.push({ id, reason: "forbidden" });
    else if (version !== undefined && version !== found.version) {
      refused.push({
        id,
        reason: "version_conflict",
        currentVersion: found.version,
      });
    }
  }
  if (refused.length > 0) return { status: "refused", projects: refused };

  const managers = unique(managerIds);
  const members = await client.query<{ id: string; mayCreate: boolean }>(
    `SELECT u.id, app.role_has_permission(wm.role_id, 'projects.create') AS "mayCreate"
       FROM workspace_member wm JOIN auth_user u ON u.id = wm.user_id
      WHERE wm.workspace_id = $1 AND u.id = ANY ($2::uuid[])
        AND u.locked_at IS NULL AND u.deleted_at IS NULL`,
    [workspaceId, managers.filter((id) => UUID.test(id))],
  );
  const managerRefusal = checkManagers(
    managers.map((id) => members.rows.find((member) => member.id === id)),
    {
      id: actor.accountId,
      mayCreate: await clientHasWorkspacePermission(
        client,
        workspaceId,
        "projects.create",
      ),
    },
  );
  if (managerRefusal) return managerRefusal;
  const groupRefusal =
    responsibleGroup &&
    (await checkNewResponsibleGroup(client, workspaceId, responsibleGroup));
  if (groupRefusal) return { status: groupRefusal };
  return {
    status: "ok",
    projectIds: [...versions.keys()],
    managerIds: managers,
    group: responsibleGroup,
  };
}

export type HandoverPreview =
  | {
      status: "ok";
      projects: {
        id: string;
        name: string;
        /** What goes along, as far as it is not in the trash. */
        tasks: number;
        pages: number;
        files: number;
        boards: number;
      }[];
      /** Who sees one of the projects for the first time then, owners of the workspace among them. */
      newReaders: PlaceReader[];
      /** Who sees one of them no more. */
      losingReaders: PlaceReader[];
      /** Who sees the history and earlier versions there for the first time. Empty when nobody does. */
      newHistoryReaders: PlaceReader[];
      /** They end with it, like when a page goes to another place. */
      endingShares: EndingShares;
      /** Of tasks that other projects have too. */
      tasks: {
        /** Members of a project who see a task of the team there for the first time. */
        newReaders: PlaceReader[];
        /** Who has a task in another personal area alone, as far as the actor sees that one. */
        losingReaders: PlaceReader[];
        /** Tasks of the team that the actor may not share: they leave the projects. */
        leaving: { id: string; title: string }[];
        /** How many more leave, which the actor does not see. */
        leavingHidden: number;
        /** Whether a task belongs to nobody then, because its assignee may not edit it any more. */
        releasesAssignee: boolean;
      };
    }
  | HandoverRefusal;

type Contents = Extract<HandoverPreview, { status: "ok" }>["projects"];

async function selectContents(
  client: PoolClient,
  projectIds: string[],
): Promise<Contents> {
  const { rows } = await client.query<Contents[number]>(
    `SELECT p.id, p.name,
            (SELECT count(*)::integer FROM task_project tp JOIN task t ON t.id = tp.task_id
              WHERE tp.project_id = p.id AND t.deleted_at IS NULL
                AND t.id NOT IN (SELECT h.task_id FROM app.handover_tasks(ARRAY[p.id]) h WHERE NOT h.stays)) AS tasks,
            (SELECT count(*)::integer FROM page g WHERE g.place_id = p.id AND g.deleted_at IS NULL) AS pages,
            (SELECT count(*)::integer FROM file f WHERE f.place_id = p.id AND f.deleted_at IS NULL) AS files,
            (SELECT count(*)::integer FROM board b WHERE b.place_id = p.id AND b.deleted_at IS NULL) AS boards
       FROM project p WHERE p.id = ANY ($1::uuid[]) ORDER BY lower(p.name), p.id`,
    [projectIds],
  );
  return rows;
}

const ORDER = "lower(u.name), lower(u.email), u.id";
/** Each account once, although it may be in several projects. */
const toReaders = (rows: PlaceReader[]): PlaceReader[] => [
  ...new Map(
    rows.map(({ id, name, roleName, external }) => [
      id,
      { id, name, roleName, external },
    ]),
  ).values(),
];

async function selectReaders(client: PoolClient, plan: Plan) {
  const { rows } = await client.query<
    PlaceReader & Record<"gains" | "loses" | "gainsHistory", boolean>
  >(
    `SELECT u.id, u.name, ${EXTERNAL_SQL} AS external,
            COALESCE(CASE WHEN x.sees THEN r.name ELSE s.name END, wr.name, 'Eigene Rolle') AS "roleName",
            x.sees AND NOT x.saw AS gains, x.saw AND NOT x.sees AS loses,
            x.reads_history AND NOT x.read_history AS "gainsHistory"
       FROM project p
      CROSS JOIN LATERAL app.handover_people(p.id, ${CHOICE}) x
       JOIN auth_user u ON u.id = x.account_id
       JOIN workspace_member wm ON wm.workspace_id = p.workspace_id AND wm.user_id = u.id
       LEFT JOIN role wr ON wr.id = wm.role_id
       LEFT JOIN role r ON r.id = x.role_id
       LEFT JOIN LATERAL (${strongestRoleSql("p.id", "u.id")}) s ON true
      WHERE p.id = ANY ($4::uuid[])
      ORDER BY ${ORDER}, p.id`,
    [...choiceOf(plan), plan.projectIds],
  );
  return {
    newReaders: toReaders(rows.filter(({ gains }) => gains)),
    losingReaders: toReaders(rows.filter(({ loses }) => loses)),
    newHistoryReaders: toReaders(
      rows.filter(({ gainsHistory }) => gainsHistory),
    ),
  };
}

async function selectTaskConsequences(client: PoolClient, plan: Plan) {
  const values = [...choiceOf(plan), plan.projectIds];
  const people = await client.query<PlaceReader & { gains: boolean }>(
    `SELECT u.id, u.name, ${EXTERNAL_SQL} AS external, x.gains,
            COALESCE(s.name, wr.name, 'Eigene Rolle') AS "roleName"
       FROM app.handover_task_people($4::uuid[], ${CHOICE}) x
       JOIN project p ON p.id = x.project_id
       JOIN auth_user u ON u.id = x.account_id
       JOIN workspace_member wm ON wm.workspace_id = p.workspace_id AND wm.user_id = u.id
       LEFT JOIN role wr ON wr.id = wm.role_id
       LEFT JOIN LATERAL (${strongestRoleSql("p.id", "u.id")}) s ON true
      ORDER BY ${ORDER}, p.id`,
    values,
  );
  // Without a title for a task that the actor does not see.
  const leaving = await client.query<{ id: string; title: string | null }>(
    `SELECT l.id, t.title
       FROM (SELECT DISTINCT h.task_id AS id FROM app.handover_tasks($1::uuid[]) h WHERE NOT h.stays) l
       LEFT JOIN task t ON t.id = l.id AND t.deleted_at IS NULL
      ORDER BY lower(t.title), l.id`,
    [plan.projectIds],
  );
  const { rows } = await client.query<{ releases: boolean }>(
    `SELECT app.handover_releases($4::uuid[], ${CHOICE}) AS releases`,
    values,
  );
  const shown = leaving.rows.flatMap(({ id, title }) =>
    title === null ? [] : [{ id, title }],
  );
  return {
    newReaders: toReaders(people.rows.filter(({ gains }) => gains)),
    losingReaders: toReaders(people.rows.filter(({ gains }) => !gains)),
    leaving: shown,
    leavingHidden: leaving.rows.length - shown.length,
    releasesAssignee: rows[0]!.releases,
  };
}

/** What handing over the projects together would do. Refused like the handover, changes nothing. */
export function previewProjectHandover(
  actor: Actor,
  workspaceId: string,
  projectIds: string[],
  choice: HandoverChoice,
): Promise<HandoverPreview> {
  if (!UUID.test(workspaceId)) return Promise.resolve({ status: "not_found" });
  const projects = projectIds.map((id) => ({ id }));
  return withActingAccount<HandoverPreview>(actor, async (client) => {
    const plan = await selectPlan(client, actor, workspaceId, projects, choice);
    if (plan.status !== "ok") return plan;
    return {
      status: "ok",
      projects: await selectContents(client, plan.projectIds),
      ...(await selectReaders(client, plan)),
      endingShares: await selectPlaceShares(client, plan.projectIds),
      tasks: await selectTaskConsequences(client, plan),
    };
  });
}

export type HandoverResult =
  | {
      status: "handed_over";
      /** visible: whether the actor still sees it. */
      projects: { id: string; name: string; visible: boolean }[];
    }
  | HandoverRefusal;

/**
 * Hands over the projects, all or none. Without projects.create the actor has to name somebody who has it,
 * and cannot be a manager themselves: nobody comes to a project of the team that way who may not create
 * one.
 */
export function handOverProjects(
  actor: Actor,
  workspaceId: string,
  projects: { id: string; version: number }[],
  choice: HandoverChoice,
): Promise<HandoverResult> {
  if (!UUID.test(workspaceId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount<HandoverResult>(actor, async (client) => {
    const groupId = choice.responsibleGroup?.id;
    await client.query(
      "SELECT app.lock_handover($1::uuid[], $2::uuid[], $3::uuid)",
      [
        projects.map(({ id }) => id).filter((id) => UUID.test(id)),
        choice.managerIds.filter((id) => UUID.test(id)),
        groupId !== undefined && UUID.test(groupId) ? groupId : null,
      ],
    );
    // After the locks: what has changed until then counts.
    const plan = await selectPlan(client, actor, workspaceId, projects, choice);
    if (plan.status !== "ok") return plan;
    const select = async () => {
      const { rows } = await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM project WHERE id = ANY ($1::uuid[]) ORDER BY lower(name), id",
        [plan.projectIds],
      );
      return rows;
    };
    const before = await select();
    await client.query(`SELECT app.hand_over_projects($4::uuid[], ${CHOICE})`, [
      ...choiceOf(plan),
      plan.projectIds,
    ]);
    const seen = new Set((await select()).map(({ id }) => id));
    return {
      status: "handed_over",
      projects: before.map((it) => ({ ...it, visible: seen.has(it.id) })),
    };
  });
}

export type HandoverCandidate = {
  accountId: string;
  name: string;
  email: string;
  /** Guest of the workspace. Display only. */
  external: boolean;
  /** Whether they may create projects of the team, which one of the managers has to when the actor may not. */
  mayCreate: boolean;
};
export type FindHandoverCandidateResult =
  | { status: "ok"; candidate: HandoverCandidate }
  | {
      status:
        "not_found" | "forbidden" | "invalid_email" | "not_workspace_member";
    };

/** The member of the workspace with an address, as in src/lib/places nobody searches by name. */
export function findHandoverCandidate(
  actor: Actor,
  workspaceId: string,
  rawEmail: string,
): Promise<FindHandoverCandidateResult> {
  if (!UUID.test(workspaceId)) return Promise.resolve({ status: "not_found" });
  const email = normalizeEmail(rawEmail);
  return withActingAccount<FindHandoverCandidateResult>(
    actor,
    async (client) => {
      if (!(await isMember(client, workspaceId)))
        return { status: "not_found" };
      if (
        actor.tokenId !== undefined ||
        !(await clientHasWorkspacePermission(
          client,
          workspaceId,
          "personal.use",
        ))
      ) {
        return { status: "forbidden" };
      }
      if (!email) return { status: "invalid_email" };
      const { rows } = await client.query<HandoverCandidate>(
        `SELECT u.id AS "accountId", u.name, u.email, ${EXTERNAL_SQL} AS external,
                app.role_has_permission(wm.role_id, 'projects.create') AS "mayCreate"
           FROM workspace_member wm JOIN auth_user u ON u.id = wm.user_id
          WHERE wm.workspace_id = $1 AND u.email = $2
            AND u.locked_at IS NULL AND u.deleted_at IS NULL`,
        [workspaceId, email],
      );
      return rows[0]
        ? { status: "ok", candidate: rows[0] }
        : { status: "not_workspace_member" };
    },
  );
}
