import { NO_GROUP } from "@/app/_ui/display-options";
import type { NewTaskTarget } from "./new-task";
import { projectOf, type TaskPlace } from "./place";
import { presetsOf, type Presets } from "./presets";
import type { QuickAddOptions } from "./values";
import type { ViewGroup, ViewOptions, ViewSource } from "./view-options";

/** Where a view offers new tasks, and what one gets that belongs to no group. For NewTaskProvider. */
export function newTaskPlaces(
  place: TaskPlace,
  groups: Pick<ViewGroup, "key" | "name" | "value">[],
  source: ViewSource,
  options: ViewOptions,
  /** Null when tasks cannot be added. */
  quickAdd: QuickAddOptions | null,
): { targets: NewTaskTarget[]; fallback: Presets } {
  const people = place.projectId === null ? [] : projectOf(place, {}).members;
  return {
    targets: groups.flatMap(({ key, name, value }) => {
      const presets = quickAdd && presetsOf(options, source, people, value);
      return presets
        ? [{ key, name: options.group === NO_GROUP ? "" : name, presets }]
        : [];
    }),
    // Without a value of a group there are always some.
    fallback: presetsOf({ ...options, group: NO_GROUP }, source, people)!,
  };
}
