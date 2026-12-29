import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { normalizeEmail } from "@/lib/auth/email";
import { withActingAccount } from "@/lib/db";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import { EXTERNAL_SQL, strongestRoleSql } from "@/lib/places";
import {
  CHOICE_SQL,
  choiceValues,
  CREATION_RIGHTS,
  lockValues,
  READER_ORDER,
  selectHandoverPlan,
  selectHandoverReaders,
  toReaders,
  type HandoverChoice,
  type HandoverKind,
  type HandoverPlan,
  type HandoverReaders,
  type HandoverRefusal,
} from "@/lib/places/handover";
import type { PlaceReader } from "@/lib/places/target";
import { selectPlaceShares, type EndingShares } from "@/lib/shares/ending";
import { shortIdSql } from "@/lib/tasks/short-id";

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

export type { HandoverChoice, HandoverRefusal } from "@/lib/places/handover";

export type HandoverPreview =
  | (HandoverReaders & {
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
      /** They end with it, like when a page goes to another place. */
      endingShares: EndingShares;
      /** Of tasks that other projects have too. */
      tasks: {
        /** Members of a project who see a task of the team there for the first time. */
        newReaders: PlaceReader[];
        /** Who has a task in another personal area alone, as far as the actor sees that one. */
        losingReaders: PlaceReader[];
        /** Tasks of the team that the actor may not share: they leave the projects. */
        leaving: { id: string; shortId: string; title: string }[];
        /** How many more leave, which the actor does not see. */
        leavingHidden: number;
        /** Whether a task belongs to nobody then, because its assignee may not edit it any more. */
        releasesAssignee: boolean;
      };
    })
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

async function selectTaskConsequences(client: PoolClient, plan: HandoverPlan) {
  const values = [...choiceValues(plan), plan.placeIds];
  const people = await client.query<PlaceReader & { gains: boolean }>(
    `SELECT u.id, u.name, ${EXTERNAL_SQL} AS external, x.gains,
            COALESCE(s.name, wr.name, 'Eigene Rolle') AS "roleName"
       FROM app.handover_task_people($4::uuid[], ${CHOICE_SQL}) x
       JOIN project p ON p.id = x.project_id
       JOIN auth_user u ON u.id = x.account_id
       JOIN workspace_member wm ON wm.workspace_id = p.workspace_id AND wm.user_id = u.id
       LEFT JOIN role wr ON wr.id = wm.role_id
       LEFT JOIN LATERAL (${strongestRoleSql("p.id", "u.id")}) s ON true
      ORDER BY ${READER_ORDER}, p.id`,
    values,
  );
  // Without a title for a task that the actor does not see.
  const leaving = await client.query<{
    id: string;
    shortId: string;
    title: string | null;
  }>(
    `SELECT l.id, ${shortIdSql("t.id")} AS "shortId", t.title
       FROM (SELECT DISTINCT h.task_id AS id FROM app.handover_tasks($1::uuid[]) h WHERE NOT h.stays) l
       LEFT JOIN task t ON t.id = l.id AND t.deleted_at IS NULL
      ORDER BY lower(t.title), l.id`,
    [plan.placeIds],
  );
  const { rows } = await client.query<{ releases: boolean }>(
    `SELECT app.handover_releases($4::uuid[], ${CHOICE_SQL}) AS releases`,
    values,
  );
  const shown = leaving.rows.flatMap(({ id, shortId, title }) =>
    title === null ? [] : [{ id, shortId, title }],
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
    const plan = await selectHandoverPlan(
      client,
      actor,
      workspaceId,
      "project",
      projects,
      choice,
    );
    if (plan.status !== "ok") return plan;
    return {
      status: "ok",
      projects: await selectContents(client, plan.placeIds),
      ...(await selectHandoverReaders(client, plan)),
      endingShares: await selectPlaceShares(client, plan.placeIds),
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
    await client.query(
      "SELECT app.lock_handover($1::uuid[], $2::uuid[], $3::uuid)",
      lockValues(projects, choice),
    );
    // After the locks: what has changed until then counts.
    const plan = await selectHandoverPlan(
      client,
      actor,
      workspaceId,
      "project",
      projects,
      choice,
    );
    if (plan.status !== "ok") return plan;
    const select = async () => {
      const { rows } = await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM project WHERE id = ANY ($1::uuid[]) ORDER BY lower(name), id",
        [plan.placeIds],
      );
      return rows;
    };
    const before = await select();
    await client.query(
      `SELECT app.hand_over_projects($4::uuid[], ${CHOICE_SQL})`,
      [...choiceValues(plan), plan.placeIds],
    );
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
  /** Null for one who was not named by it. */
  email: string | null;
  /** Guest of the workspace. Display only. */
  external: boolean;
  /** Whether they may create such places of the team, which one of the managers has to when the actor may not. */
  mayCreate: boolean;
};
export type FindHandoverCandidateResult =
  | { status: "ok"; candidate: HandoverCandidate }
  | {
      status:
        "not_found" | "forbidden" | "invalid_email" | "not_workspace_member";
    };

/**
 * The member of the workspace with an address, or behind an id that a search has found. One from outside is checked first,
 * see checkPeople.
 */
export function findHandoverCandidate(
  actor: Actor,
  workspaceId: string,
  who: string | { accountId: string },
  /** What is to be handed over. */
  kind: HandoverKind = "project",
): Promise<FindHandoverCandidateResult> {
  if (!UUID.test(workspaceId)) return Promise.resolve({ status: "not_found" });
  const accountId = typeof who === "string" ? null : who.accountId;
  const email = typeof who === "string" ? normalizeEmail(who) : null;
  return withActingAccount<FindHandoverCandidateResult>(
    actor,
    async (client) => {
      const { rows: membership } = await client.query<{ member: boolean }>(
        "SELECT app.is_workspace_member($1) AS member",
        [workspaceId],
      );
      if (!membership[0]!.member) return { status: "not_found" };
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
      if (!email && !accountId) return { status: "invalid_email" };
      const { rows } = await client.query<HandoverCandidate>(
        `SELECT u.id AS "accountId", u.name, $2::text AS email, ${EXTERNAL_SQL} AS external,
                app.role_has_permission(wm.role_id, $3) AS "mayCreate"
           FROM workspace_member wm JOIN auth_user u ON u.id = wm.user_id
          WHERE wm.workspace_id = $1 AND (u.email = $2 OR u.id = $4::uuid)
            AND u.locked_at IS NULL AND u.deleted_at IS NULL`,
        [workspaceId, email, CREATION_RIGHTS[kind], accountId],
      );
      return rows[0]
        ? { status: "ok", candidate: rows[0] }
        : { status: "not_workspace_member" };
    },
  );
}
