/** Entry of the conversion process, bundled to `dist/page-converter.js`. */

import { TASKS, type Tasks } from "./tasks";

export interface Request<K extends keyof Tasks = keyof Tasks> {
  task: K;
  input: Parameters<Tasks[K]>[0];
}
export type Reply = { result: unknown } | { failure: string };

process.on("message", ({ task, input }: Request) => {
  let reply: Reply;
  try {
    reply = { result: TASKS[task](input as never) };
  } catch (error) {
    reply = { failure: describe(error) };
  }
  process.send!(reply);
});
// The process that asked is gone, even if it was killed.
process.on("disconnect", () => process.exit());

/** Where it happened. The message is left out, it may quote the page. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const { name, message, stack = "" } = error;
  const frames = stack.slice(stack.indexOf(message) + message.length);
  const [frame = ""] = frames.match(/^\s+at .*$/m) ?? [];
  return `${name} ${frame.trim()}`.trim();
}
