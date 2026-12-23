import type { ViewOptions } from "./view-options";

/** What a presentation says when it has no task to show. */
export function NoTasks({
  options,
  narrowed = false,
}: {
  options: ViewOptions;
  /** There are tasks outside of what is shown, also without a filter. */
  narrowed?: boolean;
}) {
  return (
    <p className="text-muted text-sm">
      {narrowed || Object.keys(options.filters).length > 0
        ? "Keine passenden Aufgaben."
        : "Keine Aufgaben."}
    </p>
  );
}
