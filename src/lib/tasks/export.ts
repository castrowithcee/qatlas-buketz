import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  selectEntries,
  type EntryInput,
  type EntryPage,
} from "@/lib/db/entries";
import {
  exportedFieldValuesSql,
  type ExportedFieldValues,
  type FieldType,
} from "@/lib/fields";
import { withFieldTrash } from "@/lib/fields/definitions";
import {
  exportedHiddenLinksSql,
  exportedLinksSql,
  type Link,
} from "@/lib/links/read";
import {
  inScopeSql,
  isTaskInScopeSql,
  mayNameTaskSql,
  type ExportScope,
} from "@/lib/places/private";
import { ATTACHMENT_TABLES } from "./attachments";
import { COMMENT_COLUMNS, type Comment } from "./comments";
import { HISTORY_COLUMNS, historyFrom, type HistoryEntry } from "./history";
import { selectTasks, type Task, type TaskField } from "./index";
import { shortIdSql } from "./short-id";
import { VERSION_COLUMNS, type TaskVersion } from "./versions";

/**
 * The tasks of a workspace for its export, page by page, and what can be long at them for all tasks
 * of a page at once. Row level security decides what there is to read, as for the lists.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PLAIN_FIELDS = [
  "id",
  "title",
  "description",
  "status",
  "type",
  "priority",
  "milestone",
  "labels",
  "agent",
  "planned",
  "deadline",
  "hiddenProjects",
  "hiddenParent",
  "hiddenSubtasks",
  "hiddenDependencies",
  "createdOn",
  "updatedOn",
  "createdAt",
  "updatedAt",
] as const satisfies TaskField[];
/** Of accounts and tokens, which the export does not show as ids. */
const ACTOR_FIELDS = [
  "assignee",
  "createdBy",
  "createdByToken",
] as const satisfies TaskField[];

type Person = { id: string; name: string };

/** Other tasks, projects and files by id, as far as the actor sees them. */
type Relations = {
  /** By a project that the export is about, because its code tells of it. */
  shortId: string;
  projects: { id: string; section: string | null; position: string }[];
  parent: string | null;
  blockedBy: string[];
  blocks: string[];
  /** Ids of the files. */
  attachments: string[];
  links: Omit<Link, "title" | "shortId">[];
  /** Number of further ones. */
  hiddenLinks: number;
};

/**
 * What only a project in a personal area has of a task is no part of the export. Another task there
 * counts like one that the actor does not see, where others are told of it as well.
 */
type LeftOut = {
  privateParent: boolean;
  privateBlockers: number;
  /** Projects of the task that the actor sees and the export of the own area is not about. */
  otherProjects: number;
};

export type ExportedTask = Pick<Task, (typeof PLAIN_FIELDS)[number]> &
  Relations & {
    assignee: Person | null;
    /** Without a value of a field that the actor does not see. */
    customFields: ExportedFieldValues;
    /** Number of those. */
    hiddenCustomFields: number;
    // Null without project.history, like createdAt.
    createdBy: Person | null;
    createdByAgent: boolean | null;
  };

/** The names of accounts by id. */
async function selectPeople(
  client: PoolClient,
  ids: unknown[],
): Promise<Map<string, Person>> {
  const wanted = ids.filter((id) => typeof id === "string" && UUID.test(id));
  if (wanted.length === 0) return new Map();
  const { rows } = await client.query<Person>(
    "SELECT id, name FROM auth_user WHERE id = ANY ($1::uuid[])",
    [[...new Set(wanted)]],
  );
  return new Map(rows.map((person) => [person.id, person]));
}

/** The types of those fields that the actor sees, by id. */
async function selectFieldTypes(
  client: PoolClient,
  ids: string[],
): Promise<Map<string, FieldType>> {
  const wanted = ids.filter((id) => UUID.test(id));
  if (wanted.length === 0) return new Map();
  const { rows } = await client.query<{ id: string; type: FieldType }>(
    "SELECT id, type FROM field_definition WHERE id = ANY ($1::uuid[])",
    [[...new Set(wanted)]],
  );
  return new Map(rows.map(({ id, type }) => [id, type]));
}

async function selectRelations(
  client: PoolClient,
  taskIds: string[],
  scope: ExportScope,
) {
  const mayName = (id: string) => mayNameTaskSql(scope, id);
  const { rows } = await client.query<
    Relations & LeftOut & { id: string; customFields: ExportedFieldValues }
  >(
    `SELECT t.id,
            ${shortIdSql("t.id", (project) => inScopeSql(scope, project))} AS "shortId",
            (SELECT COALESCE(json_agg(json_build_object(
                      'id', tp.project_id, 'section', tp.section_id, 'position', tp.position::text)
                      ORDER BY tp.project_id), '[]'::json)
               FROM task_project tp WHERE tp.task_id = t.id
                AND ${inScopeSql(scope, "tp.project_id")}) AS projects,
            ${
              scope === "own"
                ? `(SELECT count(*)::integer FROM task_project tp
                     WHERE tp.task_id = t.id AND NOT (${inScopeSql(scope, "tp.project_id")}))`
                : "0"
            } AS "otherProjects",
            (SELECT h.parent_id FROM task_parent h
              WHERE h.task_id = t.id AND ${mayName("h.parent_id")}) AS parent,
            EXISTS (SELECT 1 FROM task_parent h
                     WHERE h.task_id = t.id AND NOT (${mayName("h.parent_id")})) AS "privateParent",
            (SELECT count(*)::integer FROM task_dependency d
              WHERE d.task_id = t.id AND NOT (${mayName("d.blocker_id")})) AS "privateBlockers",
            ARRAY(SELECT d.blocker_id FROM task_dependency d
                   WHERE d.task_id = t.id AND ${mayName("d.blocker_id")} ORDER BY d.blocker_id) AS "blockedBy",
            ARRAY(SELECT d.task_id FROM task_dependency d
                   WHERE d.blocker_id = t.id AND ${mayName("d.task_id")} ORDER BY d.task_id) AS blocks,
            ARRAY(SELECT f.id FROM ${ATTACHMENT_TABLES}
                   WHERE a.task_id = t.id AND ${inScopeSql(scope, "a.project_id")} ORDER BY a.created_at, a.id) AS attachments,
            (SELECT COALESCE(json_agg(json_build_object(
                      'direction', l.direction, 'origin', l.origin, 'kind', l.kind, 'id', l.id)
                      ORDER BY l.direction, l.origin, l.kind, l.id), '[]'::json)
               FROM (${exportedLinksSql("'task'", "t.id", scope)}) l) AS links,
            ${exportedHiddenLinksSql("'task'", "t.id", scope)} AS "hiddenLinks",
            ${exportedFieldValuesSql("task_id", "t.id")} AS "customFields"
       FROM task t WHERE t.id = ANY ($1::uuid[])`,
    [taskIds],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

/** Those statuses and types of these lists that a task of the export of the team has. */
export function listUsedEntriesForExport(
  actor: Actor,
  workspaceId: string,
  listIds: string[],
): Promise<Set<string>> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `SELECT DISTINCT e.id FROM visible_task t
        CROSS JOIN LATERAL (VALUES (t.status_id), (t.type_id)) AS e (id)
        WHERE t.workspace_id = $1 AND ${isTaskInScopeSql("team", "t.id")}
          AND e.id IN (SELECT s.id FROM task_status s WHERE s.list_id = ANY ($2::uuid[])
                        UNION ALL SELECT y.id FROM task_type y WHERE y.list_id = ANY ($2::uuid[]))`,
      [workspaceId, listIds],
    );
    return new Set(rows.map(({ id }) => id));
  });
}

/**
 * The tasks that the actor sees in projects of the team, by id. seesHistory: whether it may read the history
 * and the earlier versions of the task. An unknown workspace has none. own: the tasks to which the
 * projects in the own personal area give the right instead.
 */
export function listTasksForExport(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: string | null },
  scope: ExportScope = "team",
): Promise<{
  items: { task: ExportedTask; seesHistory: boolean }[];
  next: string | null;
}> {
  return withActingAccount(actor, async (client) => {
    // One extra row tells whether another page follows.
    const { rows } = await client.query<{ id: string }>(
      `SELECT t.id FROM visible_task t
        WHERE t.workspace_id = $1 AND ${isTaskInScopeSql(scope, "t.id")} AND ($2::uuid IS NULL OR t.id > $2::uuid)
        ORDER BY t.id
        LIMIT $3`,
      [workspaceId, input.after, input.limit + 1],
    );
    const ids = rows.slice(0, input.limit).map(({ id }) => id);
    if (ids.length === 0) return { items: [], next: null };

    const tasks = new Map(
      (
        (await selectTasks(client, ids, [
          ...PLAIN_FIELDS,
          ...ACTOR_FIELDS,
        ])) as Pick<Task, (typeof PLAIN_FIELDS | typeof ACTOR_FIELDS)[number]>[]
      ).map((task) => [task.id, task]),
    );
    const relations = await selectRelations(client, ids, scope);
    const visibleFields = await selectFieldTypes(
      client,
      [...relations.values()].flatMap(({ customFields }) =>
        Object.keys(customFields),
      ),
    );
    const people = await selectPeople(
      client,
      [...tasks.values()].flatMap(({ assignee, createdBy }) => [
        assignee,
        createdBy,
      ]),
    );
    const person = (id: string | null) => (id && people.get(id)) || null;

    const items = ids.map((id) => {
      const task = tasks.get(id);
      const related = relations.get(id);
      // Never leaves one out without a word.
      if (!task || !related) throw new Error("A listed task cannot be read");
      const { assignee, createdBy, createdByToken, ...plain } = task;
      const { privateParent, privateBlockers, otherProjects, ...shown } =
        related;
      const values = Object.entries(related.customFields);
      const visible = values.filter(([field]) => visibleFields.has(field));
      const seesHistory = task.createdAt !== null;
      return {
        task: {
          ...plain,
          ...shown,
          hiddenProjects: plain.hiddenProjects + otherProjects,
          hiddenParent: plain.hiddenParent || privateParent,
          hiddenDependencies: {
            ...plain.hiddenDependencies,
            blockedBy: plain.hiddenDependencies.blockedBy + privateBlockers,
          },
          assignee: person(assignee),
          customFields: Object.fromEntries(visible),
          hiddenCustomFields: values.length - visible.length,
          createdBy: person(createdBy),
          createdByAgent: seesHistory ? createdByToken !== null : null,
        },
        seesHistory,
      };
    });
    return {
      items,
      next: rows.length > input.limit ? ids.at(-1)! : null,
    };
  });
}

/** A task of the team that own projects only show: where it stands there, and nothing of the task. */
export type TaskReference = Pick<ExportedTask, "id" | "projects">;

/** By id. One that the actor no longer sees through the team is left out. */
export function listTaskReferencesForExport(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: string | null },
): Promise<{ items: TaskReference[]; next: string | null }> {
  return withActingAccount(actor, async (client) => {
    // One extra row tells whether another page follows.
    const { rows } = await client.query<TaskReference>(
      `SELECT tp.task_id AS id,
              json_agg(json_build_object(
                'id', tp.project_id, 'section', tp.section_id, 'position', tp.position::text)
                ORDER BY tp.project_id) AS projects
         FROM task_project tp JOIN task t ON t.id = tp.task_id
        WHERE tp.workspace_id = $1 AND NOT tp.grants AND ${inScopeSql("own", "tp.project_id")}
          AND ($2::uuid IS NULL OR tp.task_id > $2::uuid)
        GROUP BY tp.task_id
        ORDER BY tp.task_id
        LIMIT $3`,
      [workspaceId, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit);
    return {
      items,
      next: rows.length > input.limit ? items.at(-1)!.id : null,
    };
  });
}

export type ExportedComment = Omit<Comment, "task" | "version">;

/** The comments of these tasks by their time, deleted ones without their text. */
export function listCommentsForExport(
  actor: Actor,
  taskIds: string[],
  input: EntryInput,
): Promise<EntryPage<ExportedComment>> {
  return withActingAccount(actor, async (client) => {
    const { rows, next } = await selectEntries<Comment>(
      client,
      taskIds,
      input,
      {
        columns: COMMENT_COLUMNS,
        from: "task_comment c",
        ownerId: "c.task_id",
        key: [
          ["c.created_at", "timestamptz"],
          ["c.id", "uuid"],
        ],
      },
    );
    const items = rows.map(
      ({ owner, id, author, body, createdAt, editedAt, deletedAt }) => ({
        owner,
        entry: { id, author, body, createdAt, editedAt, deletedAt },
      }),
    );
    return { items, next };
  });
}

const CUSTOM_FIELD = "customFields.";
const customFieldOf = (field: string) =>
  field.startsWith(CUSTOM_FIELD) ? field.slice(CUSTOM_FIELD.length) : "";

/**
 * An entry as the export shows it: an account with its name, and nothing of a custom field that is
 * not among the visible ones, not even its id.
 */
export function exportedEntry(
  entry: HistoryEntry,
  visibleFields: ReadonlyMap<string, FieldType>,
  people: ReadonlyMap<string, Person>,
): HistoryEntry {
  const fieldId = customFieldOf(entry.field);
  if (fieldId && !visibleFields.has(fieldId)) {
    return {
      ...entry,
      field: "customFields",
      oldValue: null,
      newValue: null,
      hidden: true,
    };
  }
  if (!namesPeople(entry, visibleFields)) return entry;
  // What the field held before it became one for persons stays as it is.
  const person = (value: unknown) => people.get(value as string) ?? value;
  return {
    ...entry,
    oldValue: person(entry.oldValue),
    newValue: person(entry.newValue),
  };
}
const namesPeople = (
  { field }: HistoryEntry,
  visibleFields: ReadonlyMap<string, FieldType>,
) =>
  field === "assignee" || visibleFields.get(customFieldOf(field)) === "person";

/** Without the entries that belong to a project in a personal area, unless the export is about that. */
const exportedHistory = (scope: ExportScope) => {
  const entries = historyFrom((id) => mayNameTaskSql(scope, id));
  return scope === "own"
    ? entries
    : `${entries}
  CROSS JOIN LATERAL (
    SELECT 1 WHERE h.project_id IS NULL OR ${inScopeSql(scope, "h.project_id")}) own`;
};

/**
 * The history of these tasks, each in the order it happened. Those whose history the actor may not
 * read have none here.
 */
export function listHistoryForExport(
  actor: Actor,
  taskIds: string[],
  input: EntryInput,
  scope: ExportScope = "team",
): Promise<EntryPage<HistoryEntry>> {
  return withActingAccount(actor, async (client) => {
    const { rows, next } = await selectEntries<HistoryEntry>(
      client,
      taskIds,
      input,
      {
        columns: HISTORY_COLUMNS,
        from: exportedHistory(scope),
        ownerId: "h.task_id",
        key: [["h.seq", "bigint"]],
      },
    );
    // What happened to a field that is deleted by now stays readable, as in the history itself.
    const visibleFields = await withFieldTrash(client, () =>
      selectFieldTypes(
        client,
        rows.map(({ field }) => customFieldOf(field)),
      ),
    );
    const people = await selectPeople(
      client,
      rows
        .filter((entry) => namesPeople(entry, visibleFields))
        .flatMap(({ oldValue, newValue }) => [oldValue, newValue]),
    );
    const items = rows.map(
      ({
        owner,
        id,
        field,
        oldValue,
        newValue,
        hidden,
        actor: by,
        createdAt,
        automation,
      }) => ({
        owner,
        entry: exportedEntry(
          {
            id,
            field,
            oldValue,
            newValue,
            hidden,
            actor: by,
            createdAt,
            // Rules are not part of an export, and one may belong to a personal area.
            automation: automation && { id: null, projectId: null },
          },
          visibleFields,
          people,
        ),
      }),
    );
    return { items, next };
  });
}

/** The earlier versions of title and description, oldest first. Otherwise like the history. */
export function listVersionsForExport(
  actor: Actor,
  taskIds: string[],
  input: EntryInput,
): Promise<EntryPage<TaskVersion>> {
  return withActingAccount(actor, async (client) => {
    const { rows, next } = await selectEntries<TaskVersion>(
      client,
      taskIds,
      input,
      {
        columns: VERSION_COLUMNS,
        from: "task_version v",
        ownerId: "v.task_id",
        key: [["v.number", "integer"]],
      },
    );
    const items = rows.map(
      ({ owner, number, title, description, author, actors, createdAt }) => ({
        owner,
        entry: { number, title, description, author, actors, createdAt },
      }),
    );
    return { items, next };
  });
}
