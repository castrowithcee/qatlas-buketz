/** HTTP front of the reader: one child process per file, with hard limits on time, memory and size. */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { z } from "zod";
import {
  MAX_KEPT_BYTES,
  MAX_MONTHS_PER_REQUEST,
  MONTH,
  readCalendarSchema,
} from "@/lib/reader/calendar";
import {
  HINTS,
  listOutcomeSchema,
  MAX_ENTRIES_PER_REQUEST,
  MAX_LIST_BYTES,
  textOutcomeSchema,
  unreadableSchema,
  type Hint,
  type UnreadableReason,
} from "@/lib/reader/protocol";
import type { Task } from "./child";
import { DEFAULT_LIMITS, type Limits } from "./limits";

export type ReaderOptions = {
  /** Script started as child with the arguments "child" and the task as JSON. */
  childScript: string;
  limits?: Partial<Limits>;
  timeoutMs?: number;
  concurrency?: number;
  heapMegabytes?: number;
  /** Buffers live outside the V8 heap, so the resident size of the child is watched too. */
  maxResidentBytes?: number;
};

/** Twice what the child takes when it ends by itself, see calendar.ts. */
const CALENDAR_TIMEOUT_MS = 20_000;

type Result = { head: string; body?: Buffer };

const unreadable = (reason: UnreadableReason): Result => ({
  head: JSON.stringify({ status: "unreadable", reason }),
});

function residentBytes(pid: number): number {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    return Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) * 1024;
  } catch {
    return 0;
  }
}

/** The answer of the child is checked like any other input: it has handled the hostile file. */
function checked(task: Task, output: Buffer): Result {
  const end = output.indexOf("\n");
  if (end < 0) return unreadable("crashed");
  try {
    const head: unknown = JSON.parse(output.subarray(0, end).toString("utf8"));
    if (task.operation === "entry") {
      return (head as { status?: string }).status === "bytes"
        ? { head: "", body: output.subarray(end + 1) }
        : { head: JSON.stringify(textOutcomeSchema.parse(head)) };
    }
    const schema = {
      text: textOutcomeSchema,
      list: listOutcomeSchema,
      calendar: z.union([readCalendarSchema, unreadableSchema]),
    }[task.operation];
    return { head: JSON.stringify(schema.parse(head)) };
  } catch {
    return unreadable("crashed");
  }
}

function runTask(
  input: Readable,
  task: Task,
  options: Required<Omit<ReaderOptions, "limits" | "concurrency">>,
): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        `--max-old-space-size=${options.heapMegabytes}`,
        // No file but its own script, no processes and no threads.
        "--permission",
        `--allow-fs-read=${options.childScript}`,
        options.childScript,
        "child",
        JSON.stringify(task),
      ],
      {
        env: {} as NodeJS.ProcessEnv,
        stdio: ["pipe", "ignore", "ignore", "pipe"],
      },
    );
    const stdin = child.stdin!;
    const output = child.stdio[3] as Readable;
    const maxOutput =
      task.operation === "entry"
        ? task.limits.partBytes + 1024
        : MAX_LIST_BYTES;

    let stopped: UnreadableReason | undefined;
    const stop = (reason: UnreadableReason) => {
      stopped ??= reason;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(
      () => stop("timeout"),
      task.operation === "calendar"
        ? Math.min(CALENDAR_TIMEOUT_MS, options.timeoutMs)
        : options.timeoutMs,
    );
    const watch = setInterval(() => {
      if (residentBytes(child.pid ?? 0) > options.maxResidentBytes) {
        stop("too-large");
      }
    }, 100);

    const chunks: Buffer[] = [];
    let produced = 0;
    output.on("data", (chunk: Buffer) => {
      produced += chunk.length;
      if (produced > maxOutput) stop("crashed");
      else chunks.push(chunk);
    });

    let received = 0;
    const count = (chunk: Buffer) => {
      received += chunk.length;
      if (received > task.limits.inputBytes) {
        input.unpipe(stdin);
        stop("too-large");
      }
    };
    const abort = () => stop("crashed");
    input.on("data", count);
    input.on("error", abort);
    // A dead child closes its end of the pipe.
    stdin.on("error", () => {});
    input.pipe(stdin);

    let settled = false;
    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      input.off("data", count);
      input.unpipe(stdin);
      if (stopped) resolve(unreadable(stopped));
      else if (code !== 0) resolve(unreadable("crashed"));
      else resolve(checked(task, Buffer.concat(chunks)));
    };
    child.on("error", () => done(null));
    child.on("close", done);
  });
}

function send(response: ServerResponse, status: number, result?: Result) {
  response.writeHead(status, {
    "content-type": result?.body
      ? "application/octet-stream"
      : "application/json",
  });
  response.end(result?.body ?? result?.head ?? "{}");
}

/** Reads the rest of the request, so that the client gets the answer instead of a broken pipe. */
async function drain(request: IncomingMessage, max: number): Promise<void> {
  if (request.readableEnded) return;
  let size = 0;
  request.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > max) request.destroy();
  });
  request.resume();
  await finished(request).catch(() => {});
}

function taskOf(url: URL, limits: Limits): Task | undefined {
  if (url.pathname === "/text") {
    const hint = url.searchParams.get("hint") as Hint | null;
    return {
      operation: "text",
      limits,
      ...(hint && HINTS.includes(hint) ? { hint } : {}),
    };
  }
  if (url.pathname === "/list") return { operation: "list", limits };
  if (url.pathname === "/calendar") {
    const months = (url.searchParams.get("months") ?? "").split(",");
    return months.every((month) => MONTH.test(month)) &&
      months.length <= MAX_MONTHS_PER_REQUEST
      ? {
          operation: "calendar",
          months,
          limits: { ...limits, inputBytes: MAX_KEPT_BYTES },
        }
      : undefined;
  }
  // Several at once, because each request sends the whole archive and starts a process.
  const index = url.searchParams.get("index");
  if (
    url.pathname === "/entry" &&
    index &&
    /^\d{1,6}(,\d{1,6})*$/.test(index)
  ) {
    const indexes = index.split(",").map(Number);
    if (indexes.length > MAX_ENTRIES_PER_REQUEST) return undefined;
    return { operation: "entry", indexes, limits };
  }
  return undefined;
}

export function createReaderServer(options: ReaderOptions): Server {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const settings = {
    childScript: options.childScript,
    timeoutMs: options.timeoutMs ?? 60_000,
    heapMegabytes: options.heapMegabytes ?? 384,
    maxResidentBytes: options.maxResidentBytes ?? 512 * 1024 * 1024,
  };
  const concurrency = options.concurrency ?? 2;
  const drainBytes = 2 * limits.inputBytes + 16 * 1024 * 1024;
  let running = 0;

  return createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://reader");
    const handle = async () => {
      if (request.method === "GET" && url.pathname === "/health") {
        return send(response, 200);
      }
      const task = request.method === "POST" && taskOf(url, limits);
      if (!task || running >= concurrency) {
        await drain(request, drainBytes);
        return send(response, task ? 503 : 404);
      }
      running++;
      try {
        const result = await runTask(request, task, settings);
        await drain(request, drainBytes);
        send(response, 200, result);
      } finally {
        running--;
      }
    };
    // Nothing about the request is logged: neither names nor content.
    handle().catch(() => response.destroy());
  });
}
