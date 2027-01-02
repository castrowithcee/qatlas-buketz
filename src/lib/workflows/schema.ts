import { z } from "zod";

/**
 * How a workflow is stored: its steps and how they are connected. What it is called, where it is and for whom it acts is
 * stored apart from it.
 *
 * Only the form is checked here, so that an unfinished workflow can be stored. What a step of a type takes stands in the
 * directory, and whether everything is there is up to check.ts.
 *
 * A new optional part keeps the version. A part that means something else needs the next one, with a step that leads
 * there as in apps/format/read.ts.
 */

export const WORKFLOW_FORMAT_VERSION = 1;
export const MAX_STEPS = 200;
export const MAX_CONNECTIONS = 500;
/** Of the whole workflow as JSON, in UTF-8. */
export const MAX_WORKFLOW_BYTES = 200_000;
export const MAX_POSITION = 100_000;
/** More than any setting needs. Deeper values would exhaust the stack. */
const MAX_DEPTH = 10;
const MAX_ISSUES = 20;

/** Without a dot, which parts the step from its data, see data.ts. */
export const NAME = /^[a-z][a-z0-9_-]{0,39}$/;
/** Of a step with a single way on. */
export const NEXT = "next";

const name = z.string().regex(NAME, {
  message: "Takes 1 to 40 of a to z, 0 to 9, _ and -, a letter first.",
});

/** Whether it is JSON that the database can hold. */
function isStorable(value: unknown, depth = MAX_DEPTH): boolean {
  if (typeof value === "string") {
    return !value.includes("\0") && value.isWellFormed();
  }
  if (typeof value === "object" && value !== null) {
    return (
      depth > 0 &&
      Object.entries(value).every(
        ([key, part]) => isStorable(key) && isStorable(part, depth - 1),
      )
    );
  }
  return value === null || typeof value === "boolean" || Number.isFinite(value);
}

const coordinate = z.int().min(-MAX_POSITION).max(MAX_POSITION);

const stepSchema = z.strictObject({
  id: name.meta({
    description:
      "Made up by whoever adds the step, unique in the workflow and the same from then on. Later steps name it to use its data.",
  }),
  type: z
    .string()
    .max(60)
    .regex(/^[a-z_]+(\.[a-z_]+)+$/, { message: "Not a type of a step." })
    .meta({ description: "One of the types in the directory." }),
  settings: z
    .record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/), z.unknown())
    .refine((settings) => isStorable(settings), {
      message: "Holds values that cannot be stored.",
      abort: true,
    })
    .default({})
    .meta({
      description:
        "By name, as the directory describes them for the type. What is missing can follow before the workflow is published.",
    }),
  position: z.strictObject({ x: coordinate, y: coordinate }).optional().meta({
    description:
      "Where it stands on the canvas. Steps without one are arranged by the app.",
  }),
});
export type WorkflowStep = z.output<typeof stepSchema>;

const connectionSchema = z.strictObject({
  from: name.meta({ description: "The id of a step." }),
  outlet: name.default(NEXT).meta({
    description: `The way out of that step, ${NEXT} without it. Steps with several ways name theirs in the directory.`,
  }),
  to: name.meta({ description: "The id of the step that follows." }),
});
export type WorkflowConnection = z.output<typeof connectionSchema>;

export const workflowSchema = z
  .strictObject({
    version: z.literal(WORKFLOW_FORMAT_VERSION),
    steps: z.array(stepSchema).max(MAX_STEPS),
    connections: z.array(connectionSchema).max(MAX_CONNECTIONS).meta({
      description:
        "An outlet leads to one step at most, and the workflow ends where none is connected. Several outlets may lead to the same step.",
    }),
  })
  .superRefine(({ steps, connections }, context) => {
    const fail = (message: string, ...path: (string | number)[]) =>
      context.addIssue({ code: "custom", message, path });
    const ids = new Set<string>();
    for (const [at, { id }] of steps.entries()) {
      if (ids.has(id)) fail("Used twice.", "steps", at, "id");
      ids.add(id);
    }
    const taken = new Set<string>();
    for (const [at, { from, outlet, to }] of connections.entries()) {
      if (!ids.has(from)) fail("No such step.", "connections", at, "from");
      if (!ids.has(to)) fail("No such step.", "connections", at, "to");
      const way = `${from}.${outlet}`;
      if (taken.has(way)) {
        fail("The outlet is connected already.", "connections", at, "outlet");
      }
      taken.add(way);
    }
  })
  .refine(
    (workflow) =>
      new TextEncoder().encode(JSON.stringify(workflow)).length <=
      MAX_WORKFLOW_BYTES,
    { message: `At most ${MAX_WORKFLOW_BYTES} bytes as JSON.` },
  );
export type Workflow = z.output<typeof workflowSchema>;

export const EMPTY_WORKFLOW: Workflow = {
  version: WORKFLOW_FORMAT_VERSION,
  steps: [],
  connections: [],
};

/** Why something is no workflow at all, not even an unfinished one. */
export type WorkflowIssue = {
  stepId: string | null;
  /** From the workflow on, such as "steps.2.position.x". */
  path: string;
  message: string;
};
export type ReadWorkflow =
  { ok: true; workflow: Workflow } | { ok: false; issues: WorkflowIssue[] };

export function readWorkflow(input: unknown): ReadWorkflow {
  const parsed = workflowSchema.safeParse(input);
  if (parsed.success) return { ok: true, workflow: parsed.data };
  const stepIdAt = (at: PropertyKey | undefined) => {
    const steps = (input as { steps?: unknown }).steps as
      Record<PropertyKey, { id?: unknown } | null> | undefined;
    const id = at === undefined ? undefined : steps?.[at]?.id;
    return typeof id === "string" ? id.slice(0, 50) : null;
  };
  return {
    ok: false,
    issues: parsed.error.issues
      .slice(0, MAX_ISSUES)
      .map(({ path, message }) => ({
        stepId: path[0] === "steps" ? stepIdAt(path[1]) : null,
        path: path.map(String).join("."),
        message,
      })),
  };
}
