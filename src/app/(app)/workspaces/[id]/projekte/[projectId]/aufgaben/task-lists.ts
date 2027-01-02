import type { StatusCategory } from "@/lib/catalogs/rules";

/**
 * Which statuses and types of a workspace a task can get: those of its own lists. The catalogs that a view holds have
 * the entries of every list, so that each task shows the ones it has.
 */

/** The ids of the lists of a task, or of a new one in a project. */
export type ListIds = { status?: string; type?: string };

type Listed = { id: string; listId?: string };

export const entriesOfList = <E extends Listed>(
  entries: readonly E[],
  listId: string | undefined,
): E[] => entries.filter((entry) => entry.listId === listId);

const listOf = (entries: readonly Listed[], id: string | null | undefined) =>
  entries.find((entry) => entry.id === id)?.listId;

/** The statuses of the list that a task with this status is in. */
export const statusesBeside = <S extends Listed>(
  statuses: readonly S[],
  status: string,
): S[] => entriesOfList(statuses, listOf(statuses, status));

/**
 * The statuses and types for a task, inactive ones included. `task` is null for a new one, which gets those of
 * `source.lists`. A task without a type needs `typeList` to be offered any.
 */
export function entriesFor<S extends Listed, T extends Listed>(
  source: { statuses: readonly S[]; types: readonly T[]; lists?: ListIds },
  task: { status: string; type?: string | null; typeList?: string } | null,
): { statuses: S[]; types: T[] } {
  return {
    statuses: task
      ? statusesBeside(source.statuses, task.status)
      : entriesOfList(source.statuses, source.lists?.status),
    types: entriesOfList(
      source.types,
      task
        ? (task.typeList ?? listOf(source.types, task.type))
        : source.lists?.type,
    ),
  };
}

/** The status that checking a task off sets, or that opens it again. */
export function checkedStatusOf<
  S extends Listed & {
    active: boolean;
    category?: StatusCategory;
    isDefaultDone?: boolean;
  },
>(
  statuses: readonly S[],
  task: { status: string; statusCategory: StatusCategory },
): S | undefined {
  return statusesBeside(statuses, task.status).find((status) =>
    task.statusCategory === "done"
      ? status.active && status.category === "open"
      : status.isDefaultDone,
  );
}
