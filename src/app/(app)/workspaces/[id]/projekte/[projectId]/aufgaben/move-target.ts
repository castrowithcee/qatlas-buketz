import type { ViewOptions } from "./view-options";

/**
 * Where a task goes, as the move form writes it. Only what the list shows counts: tasks hidden by
 * a filter or not loaded yet may stand anywhere around, the moved one lands where it was put.
 */

/** The section value and group key of the tasks without a section. */
export const NO_SECTION = "ohne";
/** `after` values that are no task: the front of the section, and its end. */
export const FRONT = "start";
export const END = "end";

export type Move = { section: string; after: string };
export type MoveChoice = Move & {
  id: string;
  label: string;
  disabled?: boolean;
};

/** Tasks can only be reordered while the list shows the order of the project. */
export const movable = (options: ViewOptions) =>
  options.group === "abschnitt" &&
  options.sort === "reihenfolge" &&
  !options.descending;

type Group = { key: string; tasks: { id: string }[]; more: boolean };

/** What the menu of a task in this group offers: other places and, always, other sections. */
export function moveChoices(
  groups: Group[],
  sections: { id: string; name: string }[],
  section: string,
  taskId: string,
  ordered = true,
): MoveChoice[] {
  const elsewhere = [...sections, { id: NO_SECTION, name: "Ohne Abschnitt" }]
    .filter(({ id }) => id !== section)
    .map(({ id, name }) => ({
      id: `section:${id}`,
      label: `In „${name}“`,
      section: id,
      // The end of a list that goes on is out of sight.
      after:
        ordered && groups.find(({ key }) => key === id)?.more ? FRONT : END,
    }));
  if (!ordered) return elsewhere;
  const tasks = groups.find(({ key }) => key === section)?.tasks ?? [];
  const at = tasks.findIndex(({ id }) => id === taskId);
  const within = (id: string, label: string, after: string | undefined) => ({
    id,
    label,
    section,
    after: after ?? FRONT,
  });
  return [
    {
      ...within("up", "Nach oben", tasks[at - 2]?.id),
      disabled: at <= 0,
    },
    {
      ...within("down", "Nach unten", tasks[at + 1]?.id),
      disabled: at === tasks.length - 1,
    },
    { ...within("front", "An den Anfang", undefined), disabled: at <= 0 },
    ...elsewhere,
  ];
}

export type SectionPlace = {
  id: string;
  name: string;
  version: number;
  /** What `after` has to be to move it one up or down; null at the end of the way. */
  up: string | null;
  down: string | null;
};

/** Where the sections go when they move one step. */
export const sectionPlaces = (
  sections: { id: string; name: string; version: number }[],
): SectionPlace[] =>
  sections.map((section, at) => ({
    ...section,
    up: at === 0 ? null : (sections[at - 2]?.id ?? FRONT),
    down: sections[at + 1]?.id ?? null,
  }));
