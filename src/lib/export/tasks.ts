import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { getProjectFields } from "@/lib/fields";
import type { CsvDelimiter } from "@/lib/import";
import { hasProjectPermission } from "@/lib/permissions";
import { getProject } from "@/lib/projects";
import {
  listOutsidePeople,
  listProjectPeople,
  listTasksPage,
  type ListField,
  type TaskCursor,
} from "@/lib/tasks";
import { safeBaseName } from "./names";
import { csvHeader, csvRow, type ExportedTask, type Names } from "./tasks-csv";

const PAGE_SIZE = 200;
const FIELDS = [
  "id",
  "shortId",
  "title",
  "description",
  "status",
  "type",
  "priority",
  "labels",
  "assignee",
  "agent",
  "planned",
  "deadline",
  "milestone",
  "customFields",
  "parent",
  "hiddenParent",
  "blockedBy",
  "hiddenDependencies",
] as const satisfies ListField[];

export type Download = {
  fileName: string;
  /** Read page by page while the download runs, with the rights as they are then. */
  chunks: AsyncIterable<string | Buffer>;
};

async function* taskPages(
  actor: Actor,
  projectId: string,
  fields: readonly ListField[],
) {
  let after: TaskCursor | null = null;
  do {
    const page = await listTasksPage(actor, projectId, {
      filter: {},
      sort: "createdAt",
      descending: false,
      limit: PAGE_SIZE,
      after,
      fields,
    });
    if (page.status !== "ok") throw new Error("The project cannot be read");
    yield page.items as ExportedTask[];
    after = page.next;
  } while (after);
}

const byId = (entries: { id: string; name: string }[]) =>
  new Map(entries.map(({ id, name }) => [id, name]));

const NONE: ReadonlySet<string> = new Set();

/** The tasks of a project as CSV, without those to leave out; null without project.view. */
export async function exportTasks(
  actor: Actor,
  projectId: string,
  delimiter: CsvDelimiter,
  leaveOut = NONE,
): Promise<Download | null> {
  const project = await getProject(actor, projectId);
  if (
    !project ||
    !(await hasProjectPermission(actor, projectId, "project.view"))
  ) {
    return null;
  }
  const workspace = await getWorkspaceCatalogs(actor, project.workspaceId);
  const people = await listProjectPeople(actor, projectId);
  const outside = await listOutsidePeople(actor, projectId);
  if (!workspace || !people || !outside) return null;
  const bound = await getProjectFields(actor, projectId, "task");
  const fields = bound.map(({ fieldId, name, type }) => ({
    id: fieldId,
    name,
    type,
  }));
  const names: Names = {
    status: byId(workspace.catalogs.statuses),
    type: byId(workspace.catalogs["task-types"]),
    label: byId(workspace.catalogs.labels),
    person: byId([...people, ...outside]),
    option: byId(bound.flatMap(({ options }) => options)),
  };

  async function* chunks() {
    const ids = new Set<string>();
    for await (const tasks of taskPages(actor, projectId, ["id"])) {
      for (const { id } of tasks) if (!leaveOut.has(id)) ids.add(id);
    }
    yield csvHeader(fields, delimiter);
    for await (const tasks of taskPages(actor, projectId, FIELDS)) {
      yield tasks
        .filter(({ id }) => !leaveOut.has(id))
        .map((task) => csvRow(task, fields, names, ids, delimiter))
        .join("");
    }
  }
  return {
    fileName: `${safeBaseName(project.name, "Projekt")}-Aufgaben.csv`,
    chunks: chunks(),
  };
}
