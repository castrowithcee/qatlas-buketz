import {
  projectDisplay,
  projectViewQuery,
  readProjectView,
  type ProjectSource,
} from "@/app/(app)/workspaces/[id]/projekte/view-options";
import {
  columnChoices,
  filterGroups,
  readView,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/view-options";
import { optionOf, type DisplayOptions } from "@/app/_ui/display-options";
import type { FilterGroup } from "@/app/_ui/filter";
import type { StoredProjectViewOptions, StoredViewOptions } from "./rules";

/** A part of the stored options that is no longer offered to this actor: ids only. */
export type IgnoredPart = { key: string; value: string };

/** What reading left out of the stored options. */
function ignoredParts(
  stored: Omit<StoredViewOptions, "columns">,
  options: DisplayOptions,
  columns: { id: string }[],
  groups: FilterGroup[],
): IgnoredPart[] {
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
    const group = groups.find(({ id }) => id === key);
    for (const value of values) {
      // An option can stand for the value of another list.
      const meant = group && optionOf(group, value)?.id;
      if (
        ![value, value.toLowerCase(), meant].some((one) => kept.includes(one!))
      ) {
        ignored.push({ key, value });
      }
    }
  }
  for (const value of stored.fields ?? []) {
    if (!columns.some(({ id }) => id === value)) {
      ignored.push({ key: "felder", value });
    }
  }
  for (const value of Object.keys(stored.widths ?? {})) {
    if (options.widths?.[value] === undefined) {
      ignored.push({ key: "breite", value });
    }
  }
  return ignored;
}

/**
 * The stored options as they apply to the actor whose source this is, "ich" stays "ich". The display
 * options of the tasks alone decide what is valid; whatever they leave out is named.
 */
export function resolveOptions(
  stored: StoredViewOptions,
  source: ViewSource,
): { options: ViewOptions; query: string; ignored: IgnoredPart[] } {
  const options = readView(new URLSearchParams(viewQuery(stored)), source);
  const ignored = ignoredParts(
    stored,
    options,
    columnChoices(source),
    filterGroups(source),
  );
  return { options, query: viewQuery(options), ignored };
}

/** The same for a view of the project overview. */
export function resolveProjectOptions(
  stored: StoredProjectViewOptions,
  source: ProjectSource,
): { options: DisplayOptions; ignored: IgnoredPart[] } {
  const options = readProjectView(
    new URLSearchParams(projectViewQuery(stored)),
    source,
  );
  const { columns, filters } = projectDisplay(source);
  return { options, ignored: ignoredParts(stored, options, columns, filters) };
}
