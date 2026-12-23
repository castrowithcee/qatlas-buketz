/**
 * One file per process: the input on stdin, the result on fd 3 as a JSON line, for an entry followed
 * by its bytes. stdout and stderr are discarded, so no library can log content.
 */
import { createWriteStream } from "node:fs";
import type { Hint } from "@/lib/reader/protocol";
import { Unreadable, type Limits } from "./limits";
import { listEntries, readEntry, readText } from "./read";

export type Task = { limits: Limits } & (
  | { operation: "text"; hint?: Hint }
  | { operation: "list" }
  | { operation: "entry"; index: number }
);

export async function runChild(task: Task): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const data = Buffer.concat(chunks);

  let head: object;
  let bytes: Buffer | undefined;
  try {
    if (task.operation === "text") {
      head = await readText(data, task.hint, task.limits);
    } else if (task.operation === "list") {
      head = await listEntries(data, task.limits);
    } else {
      bytes = await readEntry(data, task.index, task.limits);
      head = { status: "bytes" };
    }
  } catch (error) {
    head = {
      status: "unreadable",
      reason: error instanceof Unreadable ? error.reason : "damaged",
    };
  }
  const out = createWriteStream("", { fd: 3 });
  out.write(`${JSON.stringify(head)}\n`);
  out.end(bytes, () => process.exit(0));
}
