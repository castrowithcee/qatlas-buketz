import { createContext, Script } from "node:vm";

const context = createContext({ work: undefined as unknown });
const script = new Script("work()");

/**
 * Runs `work` and throws when it takes longer. It is stopped wherever it is, so whatever it was changing must not be
 * used any more. Not for isolation, only the clock of `node:vm` is used.
 */
export function withTimeLimit<T>(timeout: number, work: () => T): T {
  context.work = work;
  try {
    return script.runInContext(context, { timeout }) as T;
  } finally {
    context.work = undefined;
  }
}
