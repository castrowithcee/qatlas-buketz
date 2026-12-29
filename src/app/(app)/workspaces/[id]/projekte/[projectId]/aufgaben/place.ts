import type { MoveProject, Person, Task } from "@/lib/tasks";

/** What the actor may do with the tasks of one project. Without server code. */
export type TaskProject = {
  canEdit: boolean;
  /** Of the people whom the filters and groups of the view name those whom a new task of the project can name. */
  members: Person[];
  /** The custom fields of its tasks; without it all of the source. */
  fieldIds?: string[];
};

/** Where the views show tasks: the page of one project, or one over several. */
export type TaskPlace = {
  workspaceId: string;
  /** Address of the page, without query. */
  path: string;
  /** Null over several projects: each task then brings its own `projects`. */
  projectId: string | null;
  /** By id, every project a shown task is opened in. */
  projects: Record<string, TaskProject>;
  /** The projects of the workspace between which the actor may move tasks. */
  moveProjects: MoveProject[];
};

type Placed = { projects?: Task["projects"] };

/** The project a task is opened and changed in; over several projects the first of its own. */
export const projectIdOf = (place: TaskPlace, task: Placed): string =>
  place.projectId ?? task.projects![0]!.id;

export const projectOf = (place: TaskPlace, task: Placed): TaskProject =>
  place.projects[projectIdOf(place, task)]!;

export const canEditAny = ({ projects }: TaskPlace) =>
  Object.values(projects).some(({ canEdit }) => canEdit);

/** For StatusChangeProvider: the project of the page, else that of each task. */
export const statusProjects = (
  place: TaskPlace,
  groups: { tasks: (Placed & { id: string })[] }[],
): string | Record<string, string> =>
  place.projectId ??
  Object.fromEntries(
    groups.flatMap(({ tasks }) =>
      tasks.map((task) => [task.id, projectIdOf(place, task)]),
    ),
  );

/** Those of the projects that a task can be moved out of, because another one can take it. */
const leavable = ({ moveProjects }: TaskPlace, ids: string[]) =>
  moveProjects.filter(
    ({ id }) =>
      ids.includes(id) &&
      moveProjects.some((other) => other.id !== id && !other.archived),
  );

/** Whether the rights allow to move tasks of this place to another project at all. */
export const canMoveAny = (place: TaskPlace) =>
  leavable(
    place,
    place.projectId === null
      ? place.moveProjects.map(({ id }) => id)
      : [place.projectId],
  ).length > 0;

/** What drags or opens a menu in a view. Under each of its projects a task has an entry of its own. */
export const entryOf = (task: { id: string }, project?: string) =>
  project === undefined ? task.id : `${project}:${task.id}`;

/** The id of the task with that entry. */
export const taskIdOf = (entry: string) =>
  entry.slice(entry.lastIndexOf(":") + 1);

/**
 * The projects a task can be moved out of; none: it cannot be moved. `project`: that of the group,
 * when the groups are projects. An entry only leaves the one it is shown in.
 */
const sourcesOf = (place: TaskPlace, task: Placed, project?: string) => {
  const from = project ?? place.projectId;
  return leavable(place, from ? [from] : task.projects!.map(({ id }) => id));
};

export const canLeave = (place: TaskPlace, task: Placed, project?: string) =>
  sourcesOf(place, task, project).length > 0;

export type MovableTask = {
  id: string;
  title: string;
  version: number;
  /** The projects it can be moved out of. */
  sources: MoveProject[];
};

/** The tasks of the view by their entry. `byProject`: the groups are projects. */
export const movableTasks = (
  place: TaskPlace,
  groups: {
    value: unknown;
    tasks: (Placed & { id: string; title: string; version: number })[];
  }[],
  byProject: boolean,
): Record<string, MovableTask> =>
  Object.fromEntries(
    groups.flatMap(({ value, tasks }) =>
      tasks.map((task) => {
        const { id, title, version } = task;
        const project = byProject ? String(value) : undefined;
        const sources = sourcesOf(place, task, project);
        return [entryOf(task, project), { id, title, version, sources }];
      }),
    ),
  );
