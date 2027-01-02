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

type Named = Listed & {
  name: string;
  active: boolean;
  category?: StatusCategory;
  isDefaultDone?: boolean;
};

/** Entries of several lists shown as one of them. `ids` are all of these, and it is active while one of them is. */
export type Joined<E> = E & { ids: string[] };

/**
 * The status that stands for this one in the list with these entries, by the rule of app.status_in_list; undefined when
 * none does.
 */
export function statusIn<S extends Named>(
  list: readonly S[],
  status: S,
): S | undefined {
  const own = list.find(({ id }) => id === status.id);
  if (own) return own;
  const usable = list.filter(
    ({ active, category }) => active && category === status.category,
  );
  return (
    usable.find(({ name }) => name === status.name) ??
    usable[0] ??
    (status.category === "discarded"
      ? list.find(({ isDefaultDone }) => isDefaultDone)
      : undefined)
  );
}

/**
 * The entries with those of one name and category in different lists as one. Those of the list `home` come first, and
 * stand for what they are joined with.
 */
export function joinNamed<E extends Named>(
  entries: readonly E[],
  home?: string,
): Joined<E>[] {
  const all: { joined: Joined<E>; lists: Set<string | undefined> }[] = [];
  for (const entry of [
    ...entriesOfList(entries, home),
    ...entries.filter(({ listId }) => listId !== home),
  ]) {
    // Within one list two of a name stay apart.
    const same = all.filter(
      ({ joined, lists }) =>
        joined.name === entry.name &&
        joined.category === entry.category &&
        !lists.has(entry.listId),
    );
    const found =
      same.find(({ joined }) => joined.active === entry.active) ?? same[0];
    if (!found) {
      all.push({
        joined: { ...entry, ids: [entry.id] },
        lists: new Set([entry.listId]),
      });
      continue;
    }
    const { joined } = found;
    const ids = [...joined.ids, entry.id];
    found.lists.add(entry.listId);
    // A new task gets the one that stands for them, so it is one that can be chosen.
    found.joined =
      entry.active && !joined.active && joined.listId !== home
        ? { ...entry, ids }
        : { ...joined, ids, active: joined.active || entry.active };
  }
  return all.map(({ joined }) => joined);
}

/** The statuses of the list `home` as columns, each with those of other lists that it stands for. Others follow. */
export function columnsOf<S extends Named>(
  statuses: readonly S[],
  home: string | undefined,
): Joined<S>[] {
  const own = entriesOfList(statuses, home);
  const columns = own.map((entry): Joined<S> => ({
    ...entry,
    ids: [entry.id],
  }));
  const others: Joined<S>[] = [];
  for (const status of statuses) {
    if (status.listId === home) continue;
    const found = statusIn(own, status);
    const column = columns.find(({ id }) => id === found?.id);
    if (column) column.ids.push(status.id);
    else others.push({ ...status, ids: [status.id] });
  }
  return [...columns, ...others];
}

const STAGES: (StatusCategory | undefined)[] = ["open", "done", "discarded"];

/** The statuses of several lists side by side: by category, then by their place in their list. One list stays as it is. */
export function inStages<S extends Named>(
  joined: Joined<S>[],
  statuses: readonly S[],
): Joined<S>[] {
  if (statuses.every(({ listId }) => listId === statuses[0]!.listId)) {
    return joined;
  }
  const places = new Map<string, number>();
  const sizes = new Map<string | undefined, number>();
  for (const { id, listId } of statuses) {
    const place = sizes.get(listId) ?? 0;
    places.set(id, place);
    sizes.set(listId, place + 1);
  }
  return [...joined].sort(
    (a, b) =>
      STAGES.indexOf(a.category) - STAGES.indexOf(b.category) ||
      places.get(a.id)! - places.get(b.id)!,
  );
}

/** Whether the heading with the status `shown` says the one of a task in it, which can be of another list. */
export function saysStatus(
  statuses: readonly Named[],
  shown: string,
  status: string,
): boolean {
  if (shown === status) return true;
  const [one, other] = [shown, status].map((id) =>
    statuses.find((entry) => entry.id === id),
  );
  return one?.name === other?.name && one?.category === other?.category;
}

/**
 * The status that a task with the status `from` gets in the column of `to`: the one that stands for that in the own
 * list of the task.
 */
export function statusFor<S extends Named>(
  statuses: readonly S[],
  from: string,
  to: string,
): S | undefined {
  const column = statuses.find(({ id }) => id === to);
  return column && statusIn(statusesBeside(statuses, from), column);
}

/**
 * The status that a task with the status `from` gets in the column of a category: of its own list the one for done, else
 * the first active one of the category; undefined when the list has none.
 */
export function statusForCategory<S extends Named>(
  statuses: readonly S[],
  from: string,
  category: StatusCategory,
): S | undefined {
  const own = statusesBeside(statuses, from).filter(
    (status) => status.active && status.category === category,
  );
  return (
    (category === "done"
      ? own.find(({ isDefaultDone }) => isDefaultDone)
      : undefined) ?? own[0]
  );
}
