import { isScanEnabled, pingScanner } from "@/lib/clamav";
import { query } from "@/lib/db";
import { hasRecentHeartbeat, jobBacklog } from "@/lib/jobs";
import { errorFields, log } from "@/lib/log";
import { appVersion } from "./version";

/** Worker beats every 10 s; three missed beats count as down. */
export const WORKER_MAX_AGE_SECONDS = 30;
// Short, a hanging scanner must not hold up the answer to the monitoring.
const SCANNER_TIMEOUT_MS = 2_000;

export type HealthReport = {
  status: "ok" | "error";
  db: "ok" | "error";
  worker: "ok" | "error";
  version: string;
  /** Seconds the oldest due job has been waiting, 0 if none is due; null if unreadable. */
  oldestDueJobSeconds: number | null;
  /** Jobs that failed for good; null if unreadable. */
  failedJobs: number | null;
  /** The virus scan; leaves status and status code alone, like the backlog. */
  virusScan: "ok" | "off" | "error";
};

async function checkScanner(): Promise<HealthReport["virusScan"]> {
  try {
    if (!isScanEnabled()) return "off";
    await pingScanner(undefined, SCANNER_TIMEOUT_MS);
    return "ok";
  } catch (error) {
    log("error", "health: scanner check failed", errorFields(error));
    return "error";
  }
}

export async function checkHealth(): Promise<HealthReport> {
  let db: HealthReport["db"] = "ok";
  let worker: HealthReport["worker"] = "ok";
  try {
    await query("SELECT 1");
  } catch (error) {
    db = "error";
    log("error", "health: database check failed", errorFields(error));
  }
  if (db === "ok") {
    try {
      if (!(await hasRecentHeartbeat(WORKER_MAX_AGE_SECONDS))) {
        worker = "error";
        log("error", "health: no recent worker heartbeat", {
          maxAgeSeconds: WORKER_MAX_AGE_SECONDS,
        });
      }
    } catch (error) {
      worker = "error";
      log("error", "health: worker check failed", errorFields(error));
    }
  } else {
    worker = "error";
  }
  // A backlog is for the monitoring to judge and leaves status and status code alone.
  let backlog: Pick<HealthReport, "oldestDueJobSeconds" | "failedJobs"> = {
    oldestDueJobSeconds: null,
    failedJobs: null,
  };
  if (db === "ok") {
    try {
      backlog = await jobBacklog();
    } catch (error) {
      log("error", "health: job backlog check failed", errorFields(error));
    }
  }
  return {
    status: db === "ok" && worker === "ok" ? "ok" : "error",
    db,
    worker,
    version: appVersion(),
    ...backlog,
    virusScan: await checkScanner(),
  };
}
