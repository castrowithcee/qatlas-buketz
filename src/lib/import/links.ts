import type { ImportedTask } from "./format";

/**
 * Parents and dependencies the source names: whether what they refer to exists, and whether they
 * close a cycle, alone or with what is in Qatlas One already. Without database access.
 */

export type LinkedTask = Pick<ImportedTask, "id" | "parent" | "blockedBy">;
/** The task that an earlier import made of an id of the source. */
export type KnownTask = { taskId: string; trashed: boolean };
/** A link in Qatlas One as app.task_links_from gives it. */
export type ExistingLink = { task: string; next: string; hidden: boolean };

/**
 * A task at the other end. taskId is null while it is not in Qatlas One, originId for a task that is
 * not from this source. A hidden one has neither.
 */
export type Reference = {
  originId: string | null;
  taskId: string | null;
  hidden: boolean;
};
export type LinkProperty = "parent" | "blockedBy";
export type LinkError = {
  /** forbidden: the task itself, without a field. The actor does not reach the one of an earlier import. */
  code: "missing_reference" | "cycle" | "forbidden";
  field: LinkProperty | null;
  /** Ids in the source. */
  references: string[];
};
export type CheckedLinks = {
  /** Not set when the source does not name it or the reference cannot be used. */
  parent?: Reference | null;
  blockedBy?: Reference[];
  errors: LinkError[];
  /** References to tasks in the trash. */
  trashed: { field: LinkProperty; originId: string }[];
};

/**
 * Numbers the strongly connected components (Tarjan, without recursion because chains are long).
 * An edge lies on a cycle exactly when both of its ends are in the same one.
 */
export function components(
  edges: ReadonlyMap<string, readonly string[]>,
): Map<string, number> {
  const component = new Map<string, number>();
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const open: string[] = [];
  for (const root of edges.keys()) {
    if (order.has(root)) continue;
    const path: { node: string; next: number }[] = [];
    const enter = (node: string) => {
      order.set(node, order.size);
      low.set(node, order.get(node)!);
      open.push(node);
      path.push({ node, next: 0 });
    };
    enter(root);
    while (path.length > 0) {
      const step = path.at(-1)!;
      const { node } = step;
      const next = edges.get(node)?.[step.next++];
      if (next !== undefined) {
        if (!order.has(next)) enter(next);
        else if (!component.has(next)) {
          low.set(node, Math.min(low.get(node)!, order.get(next)!));
        }
        continue;
      }
      path.pop();
      const parent = path.at(-1)?.node;
      if (parent !== undefined) {
        low.set(parent, Math.min(low.get(parent)!, low.get(node)!));
      }
      if (low.get(node) === order.get(node)) {
        let member: string;
        do {
          member = open.pop()!;
          component.set(member, order.get(node)!);
        } while (member !== node);
      }
    }
  }
  return component;
}

/** A task of the source in Qatlas One, or as it will be there. */
const nodesOf = (known: ReadonlyMap<string, KnownTask>) => (id: string) =>
  known.get(id)?.taskId ?? `new:${id}`;

/**
 * How many tasks lie above each one once those with a parent, or null for none, have it. The others
 * keep what they have. In this order no task comes below another one that still has to leave it.
 */
export function parentDepths(
  tasks: readonly Pick<LinkedTask, "id" | "parent">[],
  known: ReadonlyMap<string, KnownTask>,
  existing: readonly ExistingLink[],
): Map<string, number> {
  const nodeOf = nodesOf(known);
  const parents = new Map(existing.map(({ task, next }) => [task, next]));
  for (const { id, parent } of tasks) {
    if (parent === null) parents.delete(nodeOf(id));
    else if (parent !== undefined && !known.get(parent)?.trashed) {
      parents.set(nodeOf(id), nodeOf(parent));
    }
  }
  const depths = new Map<string, number>();
  const depthOf = (start: string) => {
    const path: string[] = [];
    let at: string | undefined = start;
    for (; at !== undefined && !depths.has(at); at = parents.get(at)) {
      depths.set(at, 0); // Ends a cycle, which the execution refuses later.
      path.push(at);
    }
    let depth = at === undefined ? -1 : depths.get(at)!;
    for (const node of path.reverse()) depths.set(node, ++depth);
    return depth;
  };
  return new Map(
    tasks.map(({ id }) => [id, depths.get(nodeOf(id)) ?? depthOf(nodeOf(id))]),
  );
}

/** Everything the tasks refer to that is not one of them. */
export function outsideReferences(tasks: readonly LinkedTask[]): string[] {
  const own = new Set(tasks.map(({ id }) => id));
  const outside = new Set<string>();
  for (const { parent, blockedBy } of tasks) {
    for (const id of [parent, ...(blockedBy ?? [])]) {
      if (id && !own.has(id)) outside.add(id);
    }
  }
  return [...outside];
}

/**
 * The links of every task by its id in the source, those in the trash aside, because nothing is
 * written to them. Cycles are judged as if everything the source names were taken over.
 */
export function checkLinks(
  tasks: readonly LinkedTask[],
  known: ReadonlyMap<string, KnownTask>,
  existing: Record<LinkProperty, readonly ExistingLink[]>,
): Map<string, CheckedLinks> {
  const own = new Set(tasks.map(({ id }) => id));
  const nodeOf = nodesOf(known);
  const written = tasks.filter(({ id }) => !known.get(id)?.trashed);
  const result = new Map<string, CheckedLinks>(
    written.map(({ id }) => [id, { errors: [], trashed: [] }]),
  );

  for (const field of ["parent", "blockedBy"] as const) {
    const edges = new Map<string, string[]>();
    const connect = (from: string, to: string) => {
      const list = edges.get(from);
      if (list) list.push(to);
      else edges.set(from, [to]);
    };
    const used = new Map<string, string[]>();
    const replaced = new Set<string>();
    for (const task of written) {
      const named = task[field];
      if (named === undefined) continue;
      const links = result.get(task.id)!;
      const usable: string[] = [];
      const missing: string[] = [];
      for (const id of new Set([named ?? []].flat())) {
        if (known.get(id)?.trashed) links.trashed.push({ field, originId: id });
        else if (known.has(id) || own.has(id)) usable.push(id);
        else missing.push(id);
      }
      if (missing.length > 0) {
        links.errors.push({
          code: "missing_reference",
          field,
          references: missing,
        });
      }
      const references = usable.map((id) => ({
        originId: id,
        taskId: known.get(id)?.taskId ?? null,
        hidden: false,
      }));
      if (field === "blockedBy") links.blockedBy = references;
      else if (named === null) links.parent = null;
      else if (references[0]) links.parent = references[0];
      else continue; // The parent in Qatlas One stays.
      replaced.add(nodeOf(task.id));
      used.set(task.id, usable);
      for (const id of usable) connect(nodeOf(task.id), nodeOf(id));
    }
    for (const { task, next, hidden } of existing[field]) {
      // Nobody removes a dependency on a task they do not see, but a hidden parent gives way.
      if (!replaced.has(task) || (field === "blockedBy" && hidden)) {
        connect(task, next);
      }
    }
    const component = components(edges);
    for (const [id, usable] of used) {
      const closing = usable.filter(
        (other) =>
          component.get(nodeOf(id)) !== undefined &&
          component.get(nodeOf(id)) === component.get(nodeOf(other)),
      );
      if (closing.length > 0) {
        result
          .get(id)!
          .errors.push({ code: "cycle", field, references: closing });
      }
    }
  }
  return result;
}
