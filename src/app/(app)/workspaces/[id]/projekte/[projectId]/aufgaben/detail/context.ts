import type { ReactNode } from "react";
import type { Actor } from "@/lib/auth/actor";
import type { CatalogEntry } from "@/lib/catalogs";
import type { Task } from "@/lib/tasks";
import type { ManagedList } from "../../../../kataloge/list-sheet";
import type { Control, Values } from "../values";
import type { CommentFocus } from "@/app/_ui/comments/comment-data";

/** What every section of a task gets. */
export type TaskContext = {
  actor: Actor;
  workspaceId: string;
  projectId: string;
  task: Task;
  canEdit: boolean;
  controls: Control[];
  values: Values;
  statuses: CatalogEntry[];
  /** The lists of its status and type that the actor may change, by the name of the control. */
  lists: Partial<Record<string, ManagedList>>;
  focus?: CommentFocus;
};

/**
 * One section below the header of a task: a server component. It may load its own data with the
 * actor, returns null when there is nothing the account may see, and may render client components.
 */
export type TaskSection = (context: TaskContext) => ReactNode;
