import {
  columnChoices,
  readView,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/view-options";
import type { StoredViewOptions } from "./rules";

/** A part of the stored options that the project no longer offers to this actor: ids only. */
export type IgnoredPart = { key: string; value: string };

/**
 * The stored options as they apply to the actor whose source this is, "ich" stays "ich". The display
 * options of the tasks alone decide what is valid; whatever they leave out is named.
 */
export function resolveOptions(
  stored: StoredViewOptions,
  source: ViewSource,
): { options: ViewOptions; query: string; ignored: IgnoredPart[] } {
  const options = readView(new URLSearchParams(viewQuery(stored)), source);
  const ignored: IgnoredPart[] = [];
  if (options.group !== stored.group) {
    ignored.push({ key: "gruppe", value: stored.group });
  }
  if (options.sort !== stored.sort) {
    ignored.push({ key: "sortierung", value: stored.sort });
  }
  for (const [key, values] of Object.entries(stored.filters)) {
    const kept = Object.hasOwn(options.filters, key)
      ? options.filters[key]!
      : [];
    for (const value of values) {
      if (!kept.includes(value) && !kept.includes(value.toLowerCase())) {
        ignored.push({ key, value });
      }
    }
  }
  const columns = new Set(columnChoices(source).map(({ id }) => id));
  for (const value of stored.fields ?? []) {
    if (!columns.has(value)) ignored.push({ key: "felder", value });
  }
  return { options, query: viewQuery(options), ignored };
}
