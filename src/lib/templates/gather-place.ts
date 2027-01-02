import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { selectProjectCatalogs } from "@/lib/catalogs/lists";
import { withActingAccount } from "@/lib/db";
import type { FieldType, FieldValue } from "@/lib/fields/value";
import { fieldValuesSql, type FieldValues } from "@/lib/fields/values";
import { getInstructions } from "@/lib/instructions";
import { ConversionError } from "@/lib/pages/collab";
import { getSymbolForExport } from "@/lib/symbols";
import { CURRENT_DESCRIPTION_SQL } from "@/lib/tasks/description-sql";
import { listStoredWorkflows } from "@/lib/workflows/operations";
import {
  gatherBoards,
  gatherPages,
  LEFT_OUT,
  type GatherRefusal,
} from "./gather";
import { selectStandIns } from "./lists";
import type {
  Part,
  PartCatalogs,
  PartField,
  PartView,
  PlaceContent,
  PlacePart,
  TaskPart,
} from "./parts";
import {
  TEMPLATE_MAX_BOARDS,
  TEMPLATE_MAX_TASKS,
  type Omitted,
  type TemplatePart,
} from "./rules";
import { idsIn } from "./shared";
import { viewWithIds, viewWithoutPeople } from "./views";
import {
  carriedWorkflow,
  carryBoth,
  kindOfType,
  selectForeign,
} from "./workflows";

/**
 * Reads a whole project or teamspace as the actor sees it now, as parts that still have the ids of the originals. What
 * belongs to people or to a time stays out: members and rights, who is responsible, dates, comments, history, claims,
 * webhooks, shares. Tasks come from the project alone, whatever other projects they are in.
 */

/** How much of the tasks the actor does not see. Only for it, nobody else is told that there is anything. */
export type HiddenParts = {
  subtasks: number;
  parents: number;
  dependencies: number;
};
export type GatheredPlace = {
  status: "ok";
  parts: Part[];
  hidden: HiddenParts;
  omitted: Omitted[];
};

type Types = Map<string, FieldType>;
type TaskRow = Omit<TaskPart, "kind" | "symbol" | "fields" | "blockedBy"> & {
  customFields: FieldValues;
  hiddenSubtasks: number;
  hiddenParents: number;
  hiddenDependencies: number;
};

const kept = (values: FieldValues, types: Types): PartField[] =>
  Object.entries(values).flatMap(([id, value]) => {
    const type = types.get(id);
    return type && !LEFT_OUT.includes(type) ? [{ id, type, value }] : [];
  });

/** In their order in the project. One more than a template may have tells that there are too many. */
async function selectTasks(
  client: PoolClient,
  projectId: string,
  withFiles: boolean,
): Promise<TaskRow[]> {
  const { rows } = await client.query<TaskRow>(
    `SELECT t.id, t.title, ${CURRENT_DESCRIPTION_SQL.description} AS description, t.type_id AS type, t.priority,
            t.milestone, tp.section_id AS section,
            row_number() OVER (ORDER BY t.created_at, t.id)::integer AS created,
            above.id AS "parentId",
            ARRAY(SELECT l.label_id FROM task_label l JOIN label e ON e.id = l.label_id
                   WHERE l.task_id = t.id ORDER BY e.position, e.id) AS labels,
            ${fieldValuesSql("task_id", "t.id")} AS "customFields",
            CASE WHEN $2 THEN ARRAY(SELECT a.file_id FROM task_attachment a
                                     WHERE a.task_id = t.id ORDER BY a.created_at, a.id) ELSE '{}' END AS files,
            app.count_hidden_subtasks(t.id) AS "hiddenSubtasks",
            (above.id IS NULL AND app.has_task_parent(t.id))::integer AS "hiddenParents",
            app.count_hidden_dependencies(t.id, true) + app.count_hidden_dependencies(t.id, false) AS "hiddenDependencies"
       FROM task_project tp JOIN task t ON t.id = tp.task_id
       LEFT JOIN LATERAL (
         SELECT p.id FROM task_parent h JOIN task p ON p.id = h.parent_id AND p.deleted_at IS NULL
          WHERE h.task_id = t.id) above ON true
      WHERE tp.project_id = $1 AND t.deleted_at IS NULL
      ORDER BY tp.position, t.id LIMIT $3`,
    [projectId, withFiles, TEMPLATE_MAX_TASKS + 1],
  );
  return rows;
}

/** Who waits for whom, both of the tasks. */
async function selectBlockers(
  client: PoolClient,
  taskIds: string[],
): Promise<Map<string, string[]>> {
  const { rows } = await client.query<{ task: string; blockers: string[] }>(
    `SELECT task_id AS task, array_agg(blocker_id ORDER BY created_at, blocker_id) AS blockers FROM task_dependency
      WHERE task_id = ANY ($1::uuid[]) AND blocker_id = ANY ($1::uuid[]) GROUP BY task_id`,
    [taskIds],
  );
  return new Map(rows.map(({ task, blockers }) => [task, blockers]));
}

type ProjectRow = Omit<
  NonNullable<PlaceContent["project"]>,
  "instructions" | "sections" | "bindings" | "values" | "views" | "rules"
> & { name: string; description: string; customFields: FieldValues };

/** Null when the actor does not see the project. */
async function selectProject(client: PoolClient, id: string) {
  const { rows } = await client.query<ProjectRow>(
    `SELECT p.name, p.description, p.color, p.web_links AS "webLinks", p.sharing,
            p.history_access AS "historyAccess", p.hides_short_ids AS "hidesShortIds",
            ${fieldValuesSql("project_id", "p.id")} AS "customFields"
       FROM project p WHERE p.id = $1`,
    [id],
  );
  if (!rows[0]) return null;
  const sections = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM project_section WHERE project_id = $1 ORDER BY position, id",
    [id],
  );
  const bindings = await client.query<{
    fieldId: string;
    target: "task" | "project";
    required: boolean;
    alwaysShown: boolean;
    defaultValue: FieldValue;
  }>(
    `SELECT b.definition_id AS "fieldId", b.target, b.required, b.always_shown AS "alwaysShown", b.default_value AS "defaultValue"
       FROM project_field b JOIN field_definition f ON f.id = b.definition_id
      WHERE b.project_id = $1 AND NOT f.archived ORDER BY b.position, b.id`,
    [id],
  );
  const views = await client.query<PartView>(
    `SELECT name, presentation, options FROM saved_view
      WHERE project_id = $1 AND shared ORDER BY position, id`,
    [id],
  );
  return {
    project: rows[0],
    sections: sections.rows,
    bindings: bindings.rows,
    views: views.rows,
  };
}

async function selectFiles(
  client: PoolClient,
  placeId: string,
): Promise<Pick<PlaceContent, "folders" | "files">> {
  const folders = await client.query<PlaceContent["folders"][number]>(
    `WITH RECURSIVE down (id, name, parent_id, depth) AS (
       SELECT id, name, parent_id, 0 FROM file_folder WHERE place_id = $1 AND parent_id IS NULL
       UNION ALL
       SELECT c.id, c.name, c.parent_id, d.depth + 1 FROM down d JOIN file_folder c ON c.parent_id = d.id)
     SELECT id, name, parent_id AS "parentId" FROM down ORDER BY depth, id`,
    [placeId],
  );
  const files = await client.query<PlaceContent["files"][number]>(
    `SELECT id, folder_id AS "folderId" FROM file
      WHERE place_id = $1 AND deleted_at IS NULL AND only_for IS NULL ORDER BY created_at, id`,
    [placeId],
  );
  return { folders: folders.rows, files: files.rows };
}

/**
 * Of all labels and fields whose ids are in the value. Archived fields stay out, nobody can bind them again. The lists of
 * a project come as a whole. ids: of what the template may name by what the value does. typesGone: the types for which
 * there is none.
 */
async function selectCatalogs(
  client: PoolClient,
  placeId: string,
  value: unknown,
): Promise<{
  catalogs: PartCatalogs;
  types: Types;
  ids: Map<string, string>;
  typesGone: { id: string; name: string }[];
}> {
  const named = [...idsIn(value)];
  const { rows } = await client.query<{
    catalogs: Pick<PartCatalogs, "labels" | "fields">;
    types: Record<string, FieldType> | null;
  }>(
    `WITH fields AS (
       SELECT * FROM field_definition f WHERE f.id = ANY ($1::uuid[]) AND (f.project_id IS NULL OR f.project_id = $2))
     SELECT json_build_object(
       'labels', (SELECT COALESCE(json_agg(json_build_object('id', l.id, 'name', l.name, 'color', l.color)
                                           ORDER BY l.position, l.id), '[]')
                    FROM label l WHERE l.id = ANY ($1::uuid[])),
       'fields', (SELECT COALESCE(json_agg(json_build_object(
                    'id', f.id, 'name', f.name, 'description', f.description, 'type', f.type,
                    'isOwn', f.project_id IS NOT NULL,
                    'options', (SELECT COALESCE(json_agg(json_strip_nulls(json_build_object(
                                                           'id', o.id, 'name', o.name, 'color', o.color, 'icon', o.icon))
                                                         ORDER BY o.position, o.id), '[]')
                                  FROM field_option o
                                 WHERE o.definition_id = f.id AND (o.active OR o.id = ANY ($1::uuid[]))))
                    ORDER BY f.name, f.id), '[]')
                    FROM fields f WHERE NOT f.archived)) AS catalogs,
       (SELECT json_object_agg(f.id, f.type) FROM fields f) AS types`,
    [named, placeId],
  );
  const { catalogs, types } = rows[0]!;
  // None of a teamspace.
  const lists = await selectProjectCatalogs(client, placeId);
  const standIns = lists ? await selectStandIns(client, named, lists) : [];
  return {
    catalogs: {
      ...catalogs,
      lists: lists && {
        statuses: { id: lists.statuses.listId, name: lists.statuses.listName },
        "task-types": {
          id: lists.taskTypes.listId,
          name: lists.taskTypes.listName,
        },
      },
      statuses: (lists?.statuses.entries ?? []).map(
        ({ id, name, category, color, isDefaultDone }) => ({
          ...{ id, name, category: category!, color: color! },
          ...(isDefaultDone && { isDefaultDone }),
        }),
      ),
      taskTypes: (lists?.taskTypes.entries ?? []).map(({ id, name }) => ({
        ...{ id, name },
      })),
    },
    types: new Map(Object.entries(types ?? {})),
    ids: new Map([
      ...[
        ...catalogs.labels,
        ...catalogs.fields,
        ...catalogs.fields.flatMap(({ options }) => options),
      ].map(({ id }) => [id, id] as const),
      ...standIns.flatMap(({ id, to }) => (to ? [[id, to] as const] : [])),
    ]),
    typesGone: standIns.filter(({ kind, to }) => kind === "task-types" && !to),
  };
}

export async function gatherPlace(
  actor: Actor,
  { kind, id }: { kind: PlacePart["kind"]; id: string },
  leavesOut: readonly TemplatePart[],
): Promise<GatheredPlace | GatherRefusal> {
  const takes = (part: TemplatePart) => !leavesOut.includes(part);
  const isProject = kind === "project";
  const found = await withActingAccount(actor, async (client) => {
    const project = isProject ? await selectProject(client, id) : null;
    const teamspace = isProject
      ? undefined
      : (
          await client.query<{ name: string; description: string }>(
            "SELECT name, description FROM teamspace WHERE id = $1",
            [id],
          )
        ).rows[0];
    const about = project?.project ?? teamspace;
    if (!about) return { status: "not_found" as const };
    const tasks =
      isProject && takes("tasks")
        ? await selectTasks(client, id, takes("files"))
        : [];
    if (tasks.length > TEMPLATE_MAX_TASKS) {
      return { status: "too_many_tasks" as const };
    }
    const contents = await client.query<{ kind: "page" | "board"; id: string }>(
      `(SELECT 'page' AS kind, id FROM page
         WHERE $2 AND place_id = $1 AND parent_id IS NULL AND deleted_at IS NULL ORDER BY position, id)
       UNION ALL
       (SELECT 'board', id FROM board
         WHERE $3 AND place_id = $1 AND deleted_at IS NULL ORDER BY lower(name), id)`,
      [id, takes("pages"), takes("boards")],
    );
    const idsOf = (of: "page" | "board") =>
      contents.rows.filter((row) => row.kind === of).map((row) => row.id);
    const boards = idsOf("board");
    if (boards.length > TEMPLATE_MAX_BOARDS) {
      return { status: "too_many_boards" as const };
    }
    return {
      status: "ok" as const,
      ...{ about, project, tasks, boards, pages: idsOf("page") },
      blockers: await selectBlockers(
        client,
        tasks.map((task) => task.id),
      ),
      files: takes("files")
        ? await selectFiles(client, id)
        : { folders: [], files: [] },
    };
  });
  if (found.status !== "ok") return found;
  const { about, project, blockers, files } = found;
  const bound = new Set(
    project?.bindings.flatMap((it) =>
      it.target === "task" ? [it.fieldId] : [],
    ),
  );
  // Nothing is told of the fields of other projects of a task.
  const tasks = found.tasks.map((task) => ({
    ...task,
    customFields: Object.fromEntries(
      Object.entries(task.customFields).filter(([id]) => bound.has(id)),
    ),
  }));

  const pages = await gatherPages(actor, found.pages, { withSubpages: true });
  // One was deleted since it was listed.
  if (pages.status === "not_found")
    throw new ConversionError("conversion_busy");
  if (pages.status !== "ok") return pages;
  const boards = await gatherBoards(actor, found.boards);
  if (boards.status === "not_found") {
    throw new ConversionError("conversion_busy");
  }
  if (boards.status !== "ok") return boards;
  const stored = isProject
    ? ((await listStoredWorkflows(actor, { kind: "project", id })) ?? [])
    : [];
  const instructions = isProject
    ? await getInstructions(actor, { kind: "project", id })
    : null;

  const { catalogs, types, ids, typesGone, foreign } = await withActingAccount(
    actor,
    async (client) => ({
      foreign: await selectForeign(client, { kind: "project", id }, stored),
      ...(await selectCatalogs(client, id, [
        project && [project.project.customFields, project.bindings],
        project?.views,
        tasks.map((task) => [task.labels, task.type, task.customFields]),
        pages.parts.map(({ labels, fields }) => [labels, fields]),
        stored,
      ])),
    }),
  );
  const typesLost = typesGone.filter(({ id }) =>
    tasks.some(({ type }) => type === id),
  );
  const omitted = [...new Set(typesLost.map(({ name }) => name))].map(
    (name): Omitted => ({ kind: "task_type", name }),
  );
  const views = (project?.views ?? []).flatMap((view) => {
    const kept = viewWithoutPeople(view.options, types);
    const options = kept && viewWithIds(kept, types, ids);
    if (options) return [{ ...view, options }];
    omitted.push({ kind: "view", name: view.name });
    return [];
  });
  const workflows = stored.flatMap(
    (workflow) =>
      carryBoth(
        workflow,
        (one) =>
          carriedWorkflow(one, {
            idOf: (it) => ids.get(it) ?? (foreign.has(it) ? it : undefined),
            kindOf: (field) => kindOfType(types.get(field)),
          }),
        omitted,
      ) ?? [],
  );
  const known = new Set(tasks.map((task) => task.id));
  const { color, webLinks, sharing, historyAccess, hidesShortIds } =
    project?.project ?? {};
  const place: PlacePart = {
    ...{ kind, id, parentId: null, title: about.name },
    symbol: await getSymbolForExport(actor, id),
    place: {
      ...{ description: about.description, catalogs, ...files },
      project: project && {
        ...{ color: color!, webLinks: webLinks!, sharing: sharing! },
        ...{ historyAccess: historyAccess!, hidesShortIds: hidesShortIds! },
        instructions:
          instructions?.status === "ok" ? instructions.instructions.text : "",
        sections: project.sections,
        bindings: project.bindings.map((binding) => ({
          ...binding,
          ...(LEFT_OUT.includes(types.get(binding.fieldId)!) && {
            defaultValue: null,
          }),
        })),
        values: kept(project.project.customFields, types),
        views,
        workflows,
      },
    },
  };
  const hidden = { subtasks: 0, parents: 0, dependencies: 0 };
  const taskParts = tasks.map((row): TaskPart => {
    const { customFields, hiddenSubtasks, hiddenParents, ...rest } = row;
    const { hiddenDependencies, parentId, ...task } = rest;
    hidden.subtasks += hiddenSubtasks;
    hidden.parents += hiddenParents;
    hidden.dependencies += hiddenDependencies;
    return {
      ...task,
      kind: "task",
      symbol: null,
      type: task.type && (ids.get(task.type) ?? null),
      // Below a task that is only in other projects it stands alone.
      parentId: parentId && known.has(parentId) ? parentId : null,
      fields: kept(customFields, types),
      blockedBy: blockers.get(task.id) ?? [],
    };
  });
  return {
    status: "ok",
    parts: [place, ...taskParts, ...pages.parts, ...boards.parts],
    hidden,
    omitted,
  };
}
