/**
 * Runs tasks in a few processes of their own. One that takes too long or crashes is replaced. A thread would not do:
 * when its heap is full, Node may end the whole process with it.
 */

import { fork, type ChildProcess } from "node:child_process";
import type { Reply, Request } from "./converter";
import type { Tasks } from "./tasks";

export type ConversionErrorCode =
  /** Too many tasks are waiting. */
  | "conversion_busy"
  | "conversion_timeout"
  /** An error that no input should cause, or the process is gone. */
  | "conversion_failed";

/** The task was given up. It never says anything about the content. */
export class ConversionError extends Error {
  constructor(
    readonly code: ConversionErrorCode,
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ConversionError";
  }
}

export interface PoolOptions {
  processes: number;
  /** Tasks that wait for a process. */
  queue: number;
  /** For one task, from when it starts. */
  timeoutMs: number;
  heapMb: number;
}

interface Job {
  request: Request;
  resolve(result: unknown): void;
  reject(error: Error): void;
}

export class ProcessPool {
  private readonly idle: ChildProcess[] = [];
  private readonly waiting: Job[] = [];
  private running = 0;

  constructor(
    private readonly file: string,
    private readonly options: PoolOptions,
  ) {}

  run<K extends keyof Tasks>(
    task: K,
    input: Parameters<Tasks[K]>[0],
  ): Promise<ReturnType<Tasks[K]>> {
    return new Promise((resolve, reject) => {
      const job = { request: { task, input }, resolve, reject } as Job;
      if (this.running < this.options.processes) this.start(job);
      else if (this.waiting.length < this.options.queue) this.waiting.push(job);
      else reject(new ConversionError("conversion_busy"));
    });
  }

  private start({ request, resolve, reject }: Job) {
    this.running++;
    const child = this.idle.pop() ?? this.create();
    const finish = (settle: () => void, isReusable: boolean) => {
      clearTimeout(timer);
      child.removeAllListeners();
      // One that is being stopped may still report an error.
      child.on("error", () => this.forget(child));
      if (isReusable) {
        child.once("exit", () => this.forget(child));
        this.idle.push(child);
      } else child.kill("SIGKILL");
      // Neither may keep this process from ending.
      child.unref();
      child.channel?.unref();
      this.running--;
      settle();
      const next = this.waiting.shift();
      if (next) this.start(next);
    };
    const fail = (code: ConversionErrorCode, detail = "") =>
      finish(
        () => reject(new ConversionError(code, `${request.task} ${detail}`)),
        false,
      );

    const timer = setTimeout(
      () => fail("conversion_timeout"),
      this.options.timeoutMs,
    );
    child.removeAllListeners();
    child.on("message", (reply: Reply) => {
      if ("result" in reply) finish(() => resolve(reply.result), true);
      else fail("conversion_failed", reply.failure);
    });
    child.on("error", (error: NodeJS.ErrnoException) =>
      fail("conversion_failed", error.code ?? error.name),
    );
    child.on("exit", (code, signal) =>
      fail("conversion_failed", `exit ${signal ?? code}`),
    );
    child.ref();
    child.channel?.ref();
    child.send(request);
  }

  private create(): ChildProcess {
    return fork(this.file, [], {
      // It reads what others wrote, so it gets no secrets.
      env: {} as NodeJS.ProcessEnv,
      // Not those of this process, such as an inspector port.
      execArgv: [`--max-old-space-size=${this.options.heapMb}`],
      // Keeps bytes as bytes.
      serialization: "advanced",
      // Libraries may print what they stumble over, which can be content.
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
  }

  private forget(child: ChildProcess) {
    const index = this.idle.indexOf(child);
    if (index >= 0) this.idle.splice(index, 1);
  }
}
