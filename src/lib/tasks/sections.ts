import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasProjectPermission } from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import { recordHistory, type HistoryChange } from "./history";
import { recordTaskIn } from "./record";
import { normalizeSectionName } from "./rules";

/**
 * Sections of a project and the place of its tasks. The tasks of a project have one order across
 * all sections, so a section shows its tasks in that order. Reading needs project.view, writing
 * project.edit in this very project: the place says nothing about other projects of the task.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Denied = { status: "not_found" | "forbidden" };

/** Why the actor may not edit in the project, its workspace when it may. */
async function editableProject(
  client: PoolClient,
  projectId: string,
): Promise<Denied | { status: "ok"; workspaceId: string }> {
  if (!UUID.test(projectId)) return { status: "not_found" };
  const project = await client.query<{ workspaceId: string }>(
    `SELECT workspace_id AS "workspaceId" FROM project WHERE id = $1`,
    [projectId],
  );
  if (!project.rows[0]) return { status: "not_found" };
  if (!(await clientHasProjectPermission(client, projectId, "project.edit"))) {
    return { status: "forbidden" };
  }
  return { status: "ok", workspaceId: project.rows[0].workspaceId };
}

/**
 * Serializes whatever changes the order of a project or its sections: a position is judged by
 * other rows, and a section must not vanish while a task moves into it.
 */
export const lockOrder = (client: PoolClient, projectId: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `project_order:${projectId.toLowerCase()}`,
  ]);

export type Section = { id: string; name: string; version: number };
type SectionRow = Section & { position: string };
const SECTION_COLUMNS = "id, name, version, position::text AS position";
const toSection = ({ id, name, version }: SectionRow): Section => ({
  id,
  name,
  version,
});

export type SectionCursor = { position: string; id: string };
export type SectionPage = { items: Section[]; next: SectionCursor | null };

/** The sections of a project in their order; null when the actor does not see the project. */
export function listSections(
  actor: Actor,
  projectId: string,
  input: { limit: number; after: SectionCursor | null },
): Promise<SectionPage | null> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return null;
    }
    const result = await client.query<SectionRow>(
      `SELECT ${SECTION_COLUMNS} FROM project_section s
        WHERE s.project_id = $1
          AND ($2::numeric IS NULL OR (s.position, s.id) > ($2::numeric, $3::uuid))
        ORDER BY s.position, s.id LIMIT $4`,
      [
        projectId,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(toSection),
      next:
        last && result.rows.length > input.limit
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

async function selectSection(
  client: PoolClient,
  projectId: string,
  sectionId: string,
): Promise<SectionRow | null> {
  if (!UUID.test(sectionId)) return null;
  const result = await client.query<SectionRow>(
    `SELECT ${SECTION_COLUMNS} FROM project_section WHERE project_id = $1 AND id = $2`,
    [projectId, sectionId],
  );
  return result.rows[0] ?? null;
}

const recordSection = (
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  section: Section,
  kind: "upsert" | "delete" = "upsert",
) =>
  recordChange(client, {
    workspaceId,
    projectId,
    objectType: "project_section",
    objectId: section.id,
    kind,
    version: section.version,
  });

export type CreateSectionResult =
  { status: "created"; section: Section } | { status: "invalid_name" } | Denied;

/** Adds a section behind all others. */
export async function createSection(
  actor: Actor,
  projectId: string,
  input: { name: string },
): Promise<CreateSectionResult> {
  const name = normalizeSectionName(input.name);
  if (name === null) return { status: "invalid_name" };
  return withActingAccount(actor, async (client) => {
    const access = await editableProject(client, projectId);
    if (access.status !== "ok") return access;
    await lockOrder(client, projectId);
    const id = randomUUID();
    await client.query(
      `INSERT INTO project_section (id, workspace_id, project_id, name, position)
       SELECT $1::uuid, $2::uuid, $3::uuid, $4::text, COALESCE(max(position), 0) + 1
         FROM project_section WHERE project_id = $3`,
      [id, access.workspaceId, projectId, name],
    );
    const section = toSection((await selectSection(client, projectId, id))!);
    await recordSection(client, access.workspaceId, projectId, section);
    return { status: "created" as const, section };
  });
}

export type ChangeSectionResult =
  | { status: "changed"; section: Section }
  /** invalid_after: the section itself or not in this project. */
  | { status: "invalid_name" | "invalid_after" }
  | Denied
  | VersionConflict;

/** Renames a section or moves it directly behind another one, null moves it to the front. */
export async function changeSection(
  actor: Actor,
  projectId: string,
  sectionId: string,
  change: { version: number; name?: string; after?: string | null },
): Promise<ChangeSectionResult> {
  const name =
    change.name === undefined ? undefined : normalizeSectionName(change.name);
  if (name === null) return { status: "invalid_name" };
  return withActingAccount(actor, async (client) => {
    const access = await editableProject(client, projectId);
    if (access.status !== "ok") return access;
    await lockOrder(client, projectId);
    const before = await selectSection(client, projectId, sectionId);
    if (!before) return { status: "not_found" as const };
    const conflict = await lockVersion(
      client,
      "project_section",
      before.id,
      change.version,
    );
    if (conflict) return conflict;
    let position: string | null = before.position;
    if (change.after !== undefined) {
      position = await positionBehind(
        client,
        {
          table: "project_section",
          ownerColumn: "project_id",
          ownerId: projectId,
        },
        before.id,
        change.after?.toLowerCase() ?? null,
      );
      if (position === null) return { status: "invalid_after" as const };
    }
    await client.query(
      "UPDATE project_section SET name = $2, position = $3::numeric WHERE id = $1",
      [before.id, name ?? before.name, position],
    );
    const section = toSection(
      (await selectSection(client, projectId, before.id))!,
    );
    if (section.version !== before.version) {
      await recordSection(client, access.workspaceId, projectId, section);
    }
    return { status: "changed" as const, section };
  });
}

export type RemoveSectionResult =
  { status: "removed" } | Denied | VersionConflict;

/** Removes a section. Its tasks stay in the project, in their order and without a section. */
export function removeSection(
  actor: Actor,
  projectId: string,
  sectionId: string,
  version: number,
): Promise<RemoveSectionResult> {
  return withActingAccount(actor, async (client) => {
    const access = await editableProject(client, projectId);
    if (access.status !== "ok") return access;
    const { workspaceId } = access;
    await lockOrder(client, projectId);
    const section = await selectSection(client, projectId, sectionId);
    if (!section) return { status: "not_found" as const };
    const conflict = await lockVersion(
      client,
      "project_section",
      section.id,
      version,
    );
    if (conflict) return conflict;
    const tasks = await client.query<{ id: string; version: number }>(
      `UPDATE task_project tp SET section_id = NULL FROM task t
        WHERE tp.project_id = $1 AND tp.section_id = $2 AND t.id = tp.task_id
        RETURNING t.id, t.version`,
      [projectId, section.id],
    );
    await client.query("DELETE FROM project_section WHERE id = $1", [
      section.id,
    ]);
    for (const { id } of tasks.rows) {
      await recordHistory(client, { id, workspaceId }, [
        sectionEntry(projectId, section.id, null),
      ]);
    }
    for (const task of tasks.rows) {
      await recordTaskIn(client, workspaceId, projectId, task);
    }
    await recordSection(client, workspaceId, projectId, section, "delete");
    return { status: "removed" as const };
  });
}

/** Where a task stands in one project. */
export type Placement = {
  task: string;
  project: string;
  section: string | null;
  /** Compares as a number within the project. */
  position: string;
  version: number;
};
type PlacementRow = Placement & { workspaceId: string; taskVersion: number };

async function selectPlacement(
  client: PoolClient,
  projectId: string,
  taskId: string,
): Promise<PlacementRow | null> {
  if (!UUID.test(projectId) || !UUID.test(taskId)) return null;
  const result = await client.query<PlacementRow>(
    `SELECT tp.task_id AS task, tp.project_id AS project, tp.section_id AS section,
            tp.position::text AS position, tp.version,
            tp.workspace_id AS "workspaceId", t.version AS "taskVersion"
       FROM task_project tp JOIN task t ON t.id = tp.task_id
      WHERE tp.project_id = $1 AND tp.task_id = $2`,
    [projectId, taskId],
  );
  return result.rows[0] ?? null;
}

const toPlacement = ({
  task,
  project,
  section,
  position,
  version,
}: PlacementRow): Placement => ({ task, project, section, position, version });

/** Null when the actor does not see the project or the task is not part of it. */
export function getPlacement(
  actor: Actor,
  projectId: string,
  taskId: string,
): Promise<Placement | null> {
  return withActingAccount(actor, async (client) => {
    const row = await selectPlacement(client, projectId, taskId);
    return row && toPlacement(row);
  });
}

// Both name the project, because not everybody who reads the history sees it.
const sectionEntry = (
  project: string,
  from: string | null,
  to: string | null,
): HistoryChange => ({
  field: "section",
  oldValue: { project: project.toLowerCase(), section: from },
  newValue: { project: project.toLowerCase(), section: to },
});

/**
 * The position directly behind a task of the project, null for the front, undefined for the end.
 * Only called under lockOrder. The end comes from the sequence, because a task that is being
 * created at the same time is not visible yet.
 */
async function positionFor(
  client: PoolClient,
  projectId: string,
  taskId: string,
  previous: string | null | undefined,
): Promise<string> {
  const result = await client.query<{ position: string }>(
    `SELECT (CASE WHEN $4::boolean OR n.position IS NULL THEN nextval('app.task_position_seq')
                  WHEN $3::numeric IS NULL THEN n.position - 1
                  ELSE (n.position + $3::numeric) * 0.5 END)::text AS position
       FROM (SELECT min(position) AS position FROM task_project
              WHERE project_id = $1 AND task_id <> $2
                AND ($3::numeric IS NULL OR position > $3::numeric)) n`,
    [projectId, taskId, previous ?? null, previous === undefined],
  );
  return result.rows[0]!.position;
}

/** Whether the task already stands directly behind the other one, null for first, in its section. */
async function standsBehind(
  client: PoolClient,
  placement: Placement,
  after: string | null,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `SELECT tp.task_id AS id FROM task_project tp JOIN task t ON t.id = tp.task_id
      WHERE tp.project_id = $1 AND tp.section_id IS NOT DISTINCT FROM $2::uuid
        AND (tp.position, tp.task_id) < ($3::numeric, $4::uuid)
      ORDER BY tp.position DESC, tp.task_id DESC LIMIT 1`,
    [placement.project, placement.section, placement.position, placement.task],
  );
  return (result.rows[0]?.id ?? null) === after;
}

export type MoveTaskResult =
  | { status: "moved"; placement: Placement }
  /** invalid_after: the task itself or no task of the target section. */
  | { status: "invalid_section" | "invalid_after" }
  | Denied
  | VersionConflict;

/**
 * Moves a task within one project: into a section, null for none, and directly behind another task
 * of that section, null for its front. Without after it goes to the end of a new section. Version
 * and changes are those of the placement, the task itself stays as it is.
 */
export function moveTask(
  actor: Actor,
  projectId: string,
  taskId: string,
  change: { version: number; section?: string | null; after?: string | null },
): Promise<MoveTaskResult> {
  return withActingAccount(actor, async (client) => {
    if (!(await selectPlacement(client, projectId, taskId))) {
      return { status: "not_found" as const };
    }
    const access = await editableProject(client, projectId);
    if (access.status !== "ok") return access;
    await lockOrder(client, projectId);
    const before = await selectPlacement(client, projectId, taskId);
    if (!before) return { status: "not_found" as const };
    if (before.version !== change.version) {
      return {
        status: "version_conflict" as const,
        currentVersion: before.version,
      };
    }
    const section =
      change.section === undefined
        ? before.section
        : (change.section?.toLowerCase() ?? null);
    if (
      section !== null &&
      section !== before.section &&
      !(await selectSection(client, projectId, section))
    ) {
      return { status: "invalid_section" as const };
    }

    const stays = section === before.section;
    const after = change.after?.toLowerCase() ?? change.after;
    let position = before.position;
    if (after) {
      const other = await selectPlacement(client, projectId, after);
      if (!other || other.task === before.task || other.section !== section) {
        return { status: "invalid_after" as const };
      }
      if (!stays || !(await standsBehind(client, before, after))) {
        position = await positionFor(
          client,
          before.project,
          before.task,
          other.position,
        );
      }
    } else if (after === null) {
      if (!stays || !(await standsBehind(client, before, null))) {
        position = await positionFor(client, before.project, before.task, null);
      }
    } else if (!stays) {
      position = await positionFor(
        client,
        before.project,
        before.task,
        undefined,
      );
    }
    if (stays && position === before.position) {
      return { status: "moved" as const, placement: toPlacement(before) };
    }

    await client.query(
      `UPDATE task_project SET section_id = $3, position = $4::numeric
        WHERE project_id = $1 AND task_id = $2`,
      [before.project, before.task, section, position],
    );
    const moved = (await selectPlacement(client, projectId, taskId))!;
    await recordHistory(
      client,
      { id: moved.task, workspaceId: moved.workspaceId },
      [
        stays
          ? {
              field: "position",
              oldValue: { project: moved.project, position: before.position },
              newValue: { project: moved.project, position: moved.position },
            }
          : sectionEntry(moved.project, before.section, moved.section),
      ],
    );
    await recordTaskIn(client, moved.workspaceId, moved.project, {
      id: moved.task,
      version: moved.taskVersion,
    });
    return { status: "moved" as const, placement: toPlacement(moved) };
  });
}
