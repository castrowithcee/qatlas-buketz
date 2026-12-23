/**
 * lastAttempt: the job is not tried again when the handler fails. stopping: whether the worker is
 * about to end, for a handler that can stop early without losing anything.
 */
export type JobHandler = (
  payload: unknown,
  lastAttempt: boolean,
  stopping: () => boolean,
) => Promise<void>;
export type JobHandlers = Record<string, JobHandler>;

/** Joins the handlers of all areas. Throws for a job type registered twice. */
export function collectHandlers(areas: readonly JobHandlers[]): JobHandlers {
  const handlers: JobHandlers = {};
  for (const [type, handler] of areas.flatMap((area) => Object.entries(area))) {
    if (Object.hasOwn(handlers, type)) {
      throw new Error(`Duplicate job type: ${type}`);
    }
    handlers[type] = handler;
  }
  return handlers;
}
