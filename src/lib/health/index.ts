import { query } from "@/lib/db";
import { hasRecentHeartbeat } from "@/lib/jobs";
import { errorFields, log } from "@/lib/log";
import { appVersion } from "./version";

/** Worker beats every 10 s; three missed beats count as down. */
export const WORKER_MAX_AGE_SECONDS = 30;

export type HealthReport = {
  status: "ok" | "error";
  db: "ok" | "error";
  worker: "ok" | "error";
  version: string;
};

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
  return {
    status: db === "ok" && worker === "ok" ? "ok" : "error",
    db,
    worker,
    version: appVersion(),
  };
}
