import type { Task } from "@/lib/tasks";
import type { StatusLook } from "../status";

/** What a view says of a task already. It is only looked at until the task itself is there. */
export type KnownTask = {
  title: string;
  shortId?: string | null;
  status?: StatusLook & { name: string };
  /** In words. */
  deadline?: string;
  isOverdue?: boolean;
  assignee?: { id: string; name: string };
  canEdit?: boolean;
} & Partial<Pick<Task, "priority" | "parent" | "hiddenParent">>;

/** For the link to a task: what its sheet shows at once. */
export const knownAs = (task: KnownTask) => ({
  "data-known-task": JSON.stringify(task),
});

let told: { pathname: string; known: KnownTask } | null = null;

/** The same where no link leads to the task, right before it is opened. */
export function tellKnown(pathname: string, known: KnownTask) {
  told = { pathname, known };
}

export function readKnown(pathname: string): KnownTask | null {
  const last = told;
  told = null;
  if (last?.pathname === pathname) return last.known;
  for (const link of document.querySelectorAll<HTMLAnchorElement>(
    "a[data-known-task]",
  )) {
    if (link.pathname === pathname) return JSON.parse(link.dataset.knownTask!);
  }
  return null;
}
