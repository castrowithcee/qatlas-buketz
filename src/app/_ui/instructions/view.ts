import type { InstructionsTarget } from "@/lib/instructions";

export type VersionRow = {
  id: string;
  number: number;
  author: string;
  /** Already in the words and time zone of the reader. */
  createdAt: string;
};

export type VersionRows = { items: VersionRow[]; next: string | null };

/** What the field needs to show the instructions of a workspace, project or agent. */
export type InstructionsView = {
  accountId: string;
  target: InstructionsTarget;
  text: string;
  version: number;
  changeDenied: "forbidden" | "totp_required" | null;
  /** Null for who may not see them, and while there is none. */
  versions: VersionRows | null;
};
