import type { Workflow } from "./schema";

/** Which steps are on the way to which. Also of a workflow with circles or several beginnings. */
export function createGraph(
  { steps, connections }: Workflow,
  starts: string[],
) {
  const ways = new Map<string, { outlet: string; to: string }[]>(
    steps.map(({ id }) => [id, []]),
  );
  for (const { from, outlet, to } of connections) {
    ways.get(from)?.push({ outlet, to });
  }

  /** Everything that comes after these, themselves included, without going on from `closed`. */
  const reach = (
    from: string[],
    closed?: { stepId: string; outlet?: string | undefined },
  ) => {
    const reached = new Set(from);
    for (const id of reached) {
      for (const { outlet, to } of ways.get(id) ?? []) {
        const isClosed =
          id === closed?.stepId && (closed.outlet ?? outlet) === outlet;
        if (!isClosed) reached.add(to);
      }
    }
    return reached;
  };

  const reachable = reach(starts);
  const around = new Map<string, Set<string>>();
  return {
    reachable,
    isInCircle: (id: string) =>
      reach((ways.get(id) ?? []).map(({ to }) => to)).has(id),
    /** Whether every way to the step has passed the earlier one, and left it by this outlet if one is given. */
    isBefore: (earlier: string, id: string, outlet?: string) => {
      const key = `${earlier}.${outlet ?? ""}`;
      const avoiding =
        around.get(key) ?? reach(starts, { stepId: earlier, outlet });
      around.set(key, avoiding);
      return earlier !== id && !avoiding.has(id);
    },
  };
}
