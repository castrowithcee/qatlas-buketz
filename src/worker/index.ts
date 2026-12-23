import { randomUUID } from "node:crypto";
import { closePool } from "@/lib/db";
import { runScanRound } from "@/lib/files";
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
// Read by the container healthcheck (compose.yaml): touched after each successful heartbeat.
const ALIVE_FILE = "/tmp/worker-alive";

const workerId = randomUUID();
let stopping = false;
let wake: (() => void) | undefined;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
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
async function processNext(): Promise<boolean> {
  const job = await claimNext(workerId);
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
    wake?.();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  // Not a job: one a minute would fill the queue table. Runs only while no job is due.
  let nextScanRound = 0;
  while (!stopping) {
    try {
      if (await processNext()) continue;
      if (Date.now() >= nextScanRound) {
        nextScanRound = Date.now() + SCAN_ROUND_INTERVAL_MS;
        await runScanRound();
        continue;
      }
    } catch (error) {
      log("error", "worker queue error", errorFields(error));
    }
    await sleep(POLL_INTERVAL_MS);
  }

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
