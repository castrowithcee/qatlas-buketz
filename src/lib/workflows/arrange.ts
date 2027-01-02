import type { Workflow, WorkflowStep } from "./schema";

/** Between the left and the upper edges of two steps. */
export const COLUMN = 320;
export const ROW = 160;

/**
 * Gives every step a position. Those that have one keep it. Any other stands right of everything that leads to it, in
 * the row of its way and below what is there already.
 */
export function arrange(workflow: Workflow): Workflow {
  const { steps, connections } = workflow;
  const placed = new Map<string, { x: number; y: number }>();
  for (const { id, position } of steps) {
    if (position) placed.set(id, position);
  }
  if (placed.size === steps.length) return workflow;

  const isFree = (x: number, y: number) =>
    ![...placed.values()].some(
      (other) => Math.abs(other.x - x) < COLUMN && Math.abs(other.y - y) < ROW,
    );
  const place = ({ id }: WorkflowStep) => {
    const before = connections.flatMap(({ from, outlet, to }) => {
      const position = placed.get(from);
      if (to !== id || !position) return [];
      const ways = connections.filter((other) => other.from === from);
      const way = ways.findIndex((other) => other.outlet === outlet);
      return [{ x: position.x + COLUMN, y: position.y + way * ROW }];
    });
    const x = Math.max(0, ...before.map((one) => one.x));
    let y = before[0]?.y ?? 0;
    while (!isFree(x, y)) y += ROW;
    placed.set(id, { x, y });
  };

  let waiting = steps.filter(({ id }) => !placed.has(id));
  while (waiting.length > 0) {
    const open = new Set(waiting.map(({ id }) => id));
    const isHeld = ({ id }: WorkflowStep) =>
      connections.some(({ from, to }) => to === id && open.has(from));
    // In a circle every step waits for another one, so that one of them has to begin.
    const next = waiting.find((step) => !isHeld(step)) ?? waiting[0]!;
    place(next);
    waiting = waiting.filter((step) => step !== next);
  }
  return {
    ...workflow,
    steps: steps.map((step) => ({ ...step, position: placed.get(step.id)! })),
  };
}
