import { randomUUID } from "node:crypto";
import { closePool } from "@/lib/db";
import { queueUnreadFiles, runScanRound } from "@/lib/files";
import {
  claimNext,
  complete,
  enqueueUnlessPending,
  fail,
  recordHeartbeat,
  removeHeartbeat,
} from "@/lib/jobs";
import { errorFields, log } from "@/lib/log";
import { handlers } from "./handlers";
import { writeFileSync } from "node:fs";

const HEARTBEAT_INTERVAL_MS = 10_000;
const POLL_INTERVAL_MS = 1_000;
const CLEANUP_INTERVAL_MS = 3_600_000;
const SCAN_ROUND_INTERVAL_MS = 60_000;
const UNREAD_ROUND_INTERVAL_MS = 30_000;
// Read by the container healthcheck (compose.yaml): touched after each successful heartbeat.
const ALIVE_FILE = "/tmp/worker-alive";

const workerId = randomUUID();
let stopping = false;
const wakers = new Set<() => void>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      wakers.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    wakers.add(wake);
  });
}

async function beat(): Promise<void> {
  try {
    await recordHeartbeat(workerId);
    writeFileSync(ALIVE_FILE, String(Date.now()));
  } catch (error) {
    log("error", "worker heartbeat failed", errorFields(error));
  }
}

async function scheduleCleanup(): Promise<void> {
  try {
    for (const type of [
      "idempotency.cleanup",
      "changes.cleanup",
      "tasks.purge",
      "files.cleanup",
      "imports.cleanup",
      "page_history.cleanup",
      "notifications.cleanup",
    ]) {
      await enqueueUnlessPending(type);
    }
  } catch (error) {
    log("error", "worker scheduling failed", errorFields(error));
  }
}

/** Handles one job; returns false if the queue had nothing due. */
async function processNext(
  types: Parameters<typeof claimNext>[1],
): Promise<boolean> {
  const job = await claimNext(workerId, types);
  if (!job) return false;
  try {
    const handler = handlers[job.type];
    if (!handler) throw new Error("no handler registered");
    await handler(job.payload, job.attempts >= job.maxAttempts);
    await complete(job.id);
  } catch (error) {
    const outcome = await fail(job);
    // Only id and type, never the payload.
    log("error", "job failed", {
      jobId: job.id,
      jobType: job.type,
      attempt: job.attempts,
      outcome,
      ...errorFields(error),
    });
  }
  return true;
}

/** Works through the due jobs of the types until the worker stops; idle runs when none is due. */
async function runLane(
  types: Parameters<typeof claimNext>[1],
  idle: () => Promise<boolean> = async () => false,
): Promise<void> {
  while (!stopping) {
    try {
      if ((await processNext(types)) || (await idle())) continue;
    } catch (error) {
      log("error", "worker queue error", errorFields(error));
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

let nextScanRound = 0;
/** Not a job: one a minute would fill the queue table. */
async function scanRound(): Promise<boolean> {
  if (Date.now() < nextScanRound) return false;
  nextScanRound = Date.now() + SCAN_ROUND_INTERVAL_MS;
  await runScanRound();
  return true;
}

let nextUnreadRound = 0;
/** Catches up on file versions without text, one block after the other. */
async function unreadRound(): Promise<boolean> {
  if (Date.now() < nextUnreadRound) return false;
  nextUnreadRound = Date.now() + UNREAD_ROUND_INTERVAL_MS;
  if ((await queueUnreadFiles()) === 0) return false;
  nextUnreadRound = 0;
  return true;
}

async function main(): Promise<void> {
  log("info", "worker started", { service: "worker" });
  // Fail fast (and let the restart policy retry) if the database is unreachable at startup.
  await recordHeartbeat(workerId);
  writeFileSync(ALIVE_FILE, String(Date.now()));
  const heartbeat = setInterval(() => void beat(), HEARTBEAT_INTERVAL_MS);

  await scheduleCleanup();
  const cleanup = setInterval(
    () => void scheduleCleanup(),
    CLEANUP_INTERVAL_MS,
  );

  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log("info", "worker stopping", { signal });
    for (const wake of wakers) wake();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  // Reading a file may take its whole time limit, so it has a lane of its own.
  await Promise.all([
    runLane({ except: "files.read" }, scanRound),
    runLane({ only: "files.read" }, unreadRound),
  ]);

  clearInterval(heartbeat);
  clearInterval(cleanup);
  try {
    // Removed so that health turns red immediately instead of after the max age.
    await removeHeartbeat(workerId);
  } catch (error) {
    log("error", "worker heartbeat cleanup failed", errorFields(error));
  }
  await closePool();
  log("info", "worker stopped", { service: "worker" });
}

main().catch((error) => {
  log("error", "worker crashed", errorFields(error));
  process.exit(1);
});
