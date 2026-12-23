import type { ViewOptions } from "./view-options";

/** What a presentation says when it has no task to show. */
export function NoTasks({ options }: { options: ViewOptions }) {
  return (
    <p className="text-muted text-sm">
      {Object.keys(options.filters).length > 0
        ? "Keine passenden Aufgaben."
        : "Keine Aufgaben."}
    </p>
  );
}
