import type { ValueChoice } from "../value-options";

/** What the screens of the rules of a project and of a base share. Without server code. */

export type Named = ValueChoice;

/** A rule as a list shows it. */
export type RuleEntry = {
  id: string;
  version: number;
  active: boolean;
  account: { id: string; name: string };
  /** Set when an agent created or changed it last. */
  tokenName: string | null;
  when: string;
  then: string;
  /** Why it was halted, null for one that runs or that somebody switched off. */
  halted: string | null;
  /** The last time it did something or failed to. */
  last: string;
};

/** A workflow that is more than a rule, or not published as it is now: only shown, switched and deleted here. */
export type WorkflowEntry = Omit<RuleEntry, "when" | "then"> & {
  /** Empty without one. */
  name: string;
  /** Without anything published there is nothing to switch on. */
  published: boolean;
};

export type RunItem = {
  id: string;
  time: string;
  result: string;
  reason: string | null;
  failed: boolean;
  /** What set the rule off, null once the person does not see it. */
  target: { title: string; href: string } | null;
  /** Who pressed the button, missing for other triggers. */
  by?: string;
};

export type RunPage = { items: RunItem[]; next: string | null };

export type SaveAnswer =
  | { status: "saved" }
  | {
      status: "refused";
      message: string;
      /** After a conflict: the version that another save would replace. */
      version?: number;
      /** The part of the rule that the message is about. */
      part?: "trigger" | "action";
    };
