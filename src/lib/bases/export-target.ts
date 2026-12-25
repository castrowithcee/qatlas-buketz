import type { Target } from "@/lib/pages/collab/targets";

/** What a text, a view or an app of a base can lead to. Without database access. */
export type ExportTarget = { kind: Target["kind"] | "entry"; id: string };

export const targetKey = ({ kind, id }: ExportTarget) =>
  `${kind} ${id.toLowerCase()}`;
