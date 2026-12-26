import { findTargetsAction } from "../link-actions";
import type { FindTargets } from "./reference";

/** The search for what can be named in a text of this page, task or entry of a base. */
export const findFrom =
  (kind: "page" | "task" | "base_entry", id: string): FindTargets =>
  (text) =>
    findTargetsAction(
      { kind, id },
      { text, kinds: ["page", "task", "project"] },
    );
