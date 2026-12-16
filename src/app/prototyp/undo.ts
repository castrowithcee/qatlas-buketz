import type { Task } from "./data";

/**
 * Takes one change back out of the current task. Fields and comments share one property with later
 * changes, so only the entries of this change go back.
 */
export function revertChange(
  current: Task,
  before: Task,
  change: Partial<Task>,
): Task {
  const reverted = { ...current };
  for (const name of Object.keys(change) as (keyof Task)[]) {
    Object.assign(reverted, { [name]: before[name] });
  }
  if (change.fields) {
    const changed = Object.keys(change.fields).filter(
      (id) => change.fields![id] !== before.fields[id],
    );
    reverted.fields = { ...current.fields };
    for (const id of changed) reverted.fields[id] = before.fields[id];
  }
  if (change.comments) {
    const added = change.comments.filter((c) => !before.comments.includes(c));
    reverted.comments = current.comments.filter((c) => !added.includes(c));
  }
  return reverted;
}
