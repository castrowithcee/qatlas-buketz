import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { FieldType, FieldValue } from "@/lib/fields/value";
import { VALUE_COLUMN } from "@/lib/fields/values";
import { requestMissingPreviews, textLinkAddresses } from "@/lib/link-previews";
import {
  linksOfDescription,
  recordLinkChanges,
  setTaskReferences,
} from "@/lib/links/store";
import { recordFileChange } from "@/lib/sync";
import { lockDependencies } from "./dependencies";
import { lockHierarchy } from "./hierarchy";
import { recordHistories } from "./history";
import { recordTasks } from "./record";
import type { Priority } from "./rules";

/**
 * Creates thousands of tasks with few statements, for a new project that is made of a template. The caller has made
 * the project in this transaction, has muted the webhooks and has checked what the tasks name.
 */

export type NewTask = {
  id: string;
  title: string;
  description: string;
  type: string | null;
  priority: Priority;
  milestone: boolean;
  section: string | null;
  labels: string[];
  fields: { id: string; type: FieldType; value: FieldValue }[];
  /** Orders the tasks by when they were made, from 1. Subtasks are shown in this order. */
  created: number;
  parentId: string | null;
  blockedBy: string[];
  /** Attached ones, of the project. */
  files: string[];
};
type Place = { workspaceId: string; projectId: string };

/** Per statement. Their descriptions can be large. */
const ROWS = 200;

/** Adds the tasks at the end of the project in their order, all in the first open status. */
export async function insertTasks(
  client: PoolClient,
  actor: Actor,
  { workspaceId, projectId }: Place,
  tasks: NewTask[],
): Promise<void> {
  for (let from = 0; from < tasks.length; from += ROWS) {
    const some = tasks.slice(from, from + ROWS);
    const of = <K extends keyof NewTask>(key: K) => some.map((it) => it[key]);
    await client.query(
      `INSERT INTO task_project (task_id, project_id, workspace_id, section_id, position)
       SELECT r.id, $1, $2, r.section, nextval('app.task_position_seq')
         FROM (SELECT id, section FROM unnest($3::uuid[], $4::uuid[]) WITH ORDINALITY AS u (id, section, n)
                ORDER BY n) r`,
      [projectId, workspaceId, of("id"), of("section")],
    );
    await client.query(
      `INSERT INTO task (id, workspace_id, title, description, status_id, type_id, priority, milestone, created_by,
                         created_by_token, created_at)
       SELECT u.id, $1, u.title, u.description,
              (SELECT s.id FROM task_status s WHERE s.workspace_id = $1 AND s.active AND s.category = 'open'
                ORDER BY s.position, s.id LIMIT 1),
              u.type, u.priority::app.task_priority, u.milestone, $2, $3, now() + u.created * interval '1 microsecond'
         FROM unnest($4::uuid[], $5::text[], $6::text[], $7::uuid[], $8::text[], $9::boolean[], $10::integer[])
           AS u (id, title, description, type, priority, milestone, created)`,
      [
        ...[workspaceId, actor.accountId, actor.tokenId ?? null],
        ...[of("id"), of("title"), of("description"), of("type")],
        ...[of("priority"), of("milestone"), of("created")],
      ],
    );
    const labels = some.flatMap(({ id, labels }) =>
      labels.map((label) => [id, label] as const),
    );
    if (labels.length > 0) {
      await client.query(
        `INSERT INTO task_label (task_id, label_id, workspace_id)
         SELECT u.task, u.label, $1 FROM unnest($2::uuid[], $3::uuid[]) AS u (task, label)`,
        [workspaceId, labels.map(([id]) => id), labels.map(([, it]) => it)],
      );
    }
    const values = some.flatMap((task) =>
      task.fields.map(({ id, type, value }) => ({
        ...{ task: task.id, field: id, type },
        [VALUE_COLUMN[type]]: value,
      })),
    );
    if (values.length > 0) {
      await client.query(
        `INSERT INTO field_value (workspace_id, task_id, definition_id, type, text_value, number_value, boolean_value,
                                  option_id, option_ids)
         SELECT $1, v.task, v.field, v.type, v.text_value, v.number_value, v.boolean_value, v.option_id, v.option_ids
           FROM jsonb_to_recordset($2::jsonb)
             AS v (task uuid, field uuid, type text, text_value text, number_value double precision,
                   boolean_value boolean, option_id uuid, option_ids uuid[])`,
        [workspaceId, JSON.stringify(values)],
      );
    }
    await recordHistories(
      client,
      workspaceId,
      some.map(({ id: taskId, title }) => ({
        ...{ taskId, field: "created", oldValue: null, newValue: title },
      })),
    );
  }
}

/**
 * Puts the tasks below each other, lets them wait for each other, attaches their files and derives what they link to,
 * once all tasks, pages and files are there. It holds the locks for both orders in the whole workspace, so it comes as
 * late as possible. Records the tasks as changed.
 */
export async function connectTasks(
  client: PoolClient,
  actor: Actor,
  { workspaceId, projectId }: Place,
  tasks: NewTask[],
): Promise<void> {
  if (tasks.length === 0) return;
  await lockHierarchy(client, workspaceId);
  await lockDependencies(client, workspaceId);
  const below = tasks.filter(({ parentId }) => parentId !== null);
  if (below.length > 0) {
    // Writes the history of both.
    await client.query(
      `SELECT app.set_task_parent(r.id, r.parent)
         FROM (SELECT id, parent FROM unnest($1::uuid[], $2::uuid[]) WITH ORDINALITY AS u (id, parent, n)
                ORDER BY n) r`,
      [below.map(({ id }) => id), below.map(({ parentId }) => parentId)],
    );
  }
  const waits = tasks.flatMap(({ id, blockedBy }) =>
    blockedBy.map((blocker) => ({ id, blocker })),
  );
  if (waits.length > 0) {
    // The originals wait for each other in the same way, so none of them can close a cycle.
    await client.query(
      `INSERT INTO task_dependency (task_id, blocker_id, workspace_id, created_by, created_by_token)
       SELECT u.id, u.blocker, $1, $2, $3 FROM unnest($4::uuid[], $5::uuid[]) AS u (id, blocker)`,
      [
        ...[workspaceId, actor.accountId, actor.tokenId ?? null],
        ...[waits.map(({ id }) => id), waits.map(({ blocker }) => blocker)],
      ],
    );
    await recordHistories(
      client,
      workspaceId,
      waits.flatMap(({ id, blocker }) => [
        { taskId: id, field: "blockedBy", oldValue: null, newValue: blocker },
        { taskId: blocker, field: "blocks", oldValue: null, newValue: id },
      ]),
    );
  }
  const attached = tasks.flatMap(({ id, files }) =>
    files.map((file) => ({ task: id, file })),
  );
  if (attached.length > 0) {
    const { rows } = await client.query<{
      id: string;
      task: string;
      file: string;
    }>(
      `INSERT INTO task_attachment (task_id, workspace_id, project_id, file_id, created_at)
       SELECT u.task, $1, $2, u.file, now() + u.n * interval '1 microsecond'
         FROM unnest($3::uuid[], $4::uuid[]) WITH ORDINALITY AS u (task, file, n)
       RETURNING id, task_id AS task, file_id AS file`,
      [
        ...[workspaceId, projectId],
        ...[attached.map(({ task }) => task), attached.map((it) => it.file)],
      ],
    );
    const files = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM file WHERE id = ANY ($1::uuid[])",
      [attached.map(({ file }) => file)],
    );
    const names = new Map(files.rows.map(({ id, name }) => [id, name]));
    await recordHistories(
      client,
      workspaceId,
      rows.map(({ task: taskId, file }) => ({
        ...{ taskId, field: "attachments", oldValue: null },
        newValue: { file, name: names.get(file) },
        onlyIn: projectId,
      })),
    );
    for (const { id: attachmentId, file: fileId } of rows) {
      const change = { fileId, attachmentId, kind: "upsert" as const };
      await recordFileChange(client, change);
    }
  }
  for (const { id, description } of tasks) {
    if (linksOfDescription(description).length === 0) continue;
    const linked = await setTaskReferences(client, id, description);
    await recordLinkChanges(client, linked, id);
  }
  await requestMissingPreviews(
    client,
    actor,
    workspaceId,
    tasks.flatMap(({ description }) => textLinkAddresses(description)),
  );
  await recordTasks(
    client,
    tasks.map(({ id }) => id),
  );
}
