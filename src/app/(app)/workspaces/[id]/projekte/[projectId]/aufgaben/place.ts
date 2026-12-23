import type { Person, Task } from "@/lib/tasks";

/** What the actor may do with the tasks of one project. Without server code. */
export type TaskProject = {
  canEdit: boolean;
  /** The people a task of the project can name; only the table asks for them. */
  members: Person[];
  /** The custom fields of its tasks; without it all of the source. */
  fieldIds?: string[];
};

/** Where list, board and table show tasks: the page of one project, or one over several. */
export type TaskPlace = {
  workspaceId: string;
  /** Address of the page, without query. */
  path: string;
  /** Null over several projects: each task then brings its own `projects`. */
  projectId: string | null;
  /** By id, every project a shown task is opened in. */
  projects: Record<string, TaskProject>;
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
