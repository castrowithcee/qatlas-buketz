/**
 * One file per process: the input on stdin, the result on fd 3 as a JSON line, for entries followed
 * by their bytes. stdout and stderr are discarded, so no library can log content.
 */
import { createWriteStream } from "node:fs";
import type { Hint } from "@/lib/reader/protocol";
import { readCalendar } from "./calendar";
import { Unreadable, type Limits } from "./limits";
import { listEntries, readEntries, readText } from "./read";

export type Task = { limits: Limits } & (
  | { operation: "text"; hint?: Hint }
  | { operation: "list" }
  | { operation: "entry"; indexes: number[] }
  | { operation: "calendar"; months: string[] }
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
    } else if (task.operation === "calendar") {
      head = readCalendar(data, task.months);
    } else {
      bytes = await readEntries(data, task.indexes, task.limits);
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
