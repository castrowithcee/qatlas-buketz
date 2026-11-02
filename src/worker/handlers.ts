export type JobHandler = (payload: unknown) => Promise<void>;

/** Registered job types. Only a no-op exists so far; real jobs arrive with their features. */
export const handlers: Record<string, JobHandler> = {
  noop: async () => {},
};
