import type { DependentTask } from "@/lib/tasks";
import type { TaskContext } from "./context";

export function DependenciesSection({ task }: TaskContext) {
  const { blocked, blockedBy, blocks, hiddenDependencies: hidden } = task;
  if (
    !blocked &&
    blockedBy.length + blocks.length === 0 &&
    hidden.blockedBy + hidden.blocks === 0
  ) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      {blocked && <p className="text-sm font-medium">Blockiert</p>}
      <Dependencies
        title="Wartet auf"
        tasks={blockedBy}
        hidden={hidden.blockedBy}
      />
      <Dependencies title="Blockiert" tasks={blocks} hidden={hidden.blocks} />
    </div>
  );
}

function Dependencies({
  title,
  tasks,
  hidden,
}: {
  title: string;
  tasks: DependentTask[];
  hidden: number;
}) {
  if (tasks.length === 0 && hidden === 0) return null;
  return (
    <section className="flex flex-col gap-1 text-sm">
      <h3 className="text-muted">{title}</h3>
      <ul className="list-disc pl-5">
        {tasks.map((task) => (
          <li key={task.id} className="break-words">
            {task.title}
            {task.statusCategory === "open" ? "" : " (abgeschlossen)"}
          </li>
        ))}
        {hidden > 0 && (
          <li>
            {hidden === 1
              ? "1 Aufgabe ohne Zugriff"
              : `${hidden} Aufgaben ohne Zugriff`}
          </li>
        )}
      </ul>
    </section>
  );
}
