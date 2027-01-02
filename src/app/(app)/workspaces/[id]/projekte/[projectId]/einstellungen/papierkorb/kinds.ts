import type { ReactNode } from "react";
import type { Actor } from "@/lib/auth/actor";
import { BoardTrash } from "./board-trash";
import { FieldTrash } from "./field-trash";
import { FileTrash } from "./file-trash";
import { PageTrash } from "./page-trash";
import { TaskTrash } from "./task-trash";
import { WorkflowTrash } from "./workflow-trash";

export type TrashContext = {
  actor: Actor;
  workspaceId: string;
  projectId: string;
};

/** The trash of one kind of object: a server component that loads its own data. */
export type TrashKind = (context: TrashContext) => ReactNode;

export const TRASH_KINDS: readonly TrashKind[] = [
  TaskTrash,
  PageTrash,
  BoardTrash,
  FileTrash,
  WorkflowTrash,
  FieldTrash,
];
