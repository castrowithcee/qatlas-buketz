/** What a new workspace can begin with. Without database access, so that client components can use it too. */

export const WORKSPACE_SETS = ["private", "team", "company"] as const;
export type WorkspaceSet = (typeof WORKSPACE_SETS)[number];

/** Why there is nothing of a set. */
export type WorkspaceBeginFailure =
  /** The workspace has switched off every template of it. */
  "templates_off" | "internal";

/** What an owner is shown of it. */
export type WorkspaceBegin =
  /** To be chosen, because the workspace is empty. */
  | { status: "open" }
  | { status: "pending"; set: WorkspaceSet }
  /** Nothing was made, and the choice is open again. */
  | { status: "failed"; set: WorkspaceSet; reason: WorkspaceBeginFailure };
