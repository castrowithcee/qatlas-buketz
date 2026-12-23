import {
  isScanEnabled,
  pingScanner,
  scanContent,
  type ScanVerdict,
} from "@/lib/clamav";
import { query } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { getStorage } from "@/lib/storage";
import { maxFileBytes } from "./upload";

// A hanging connection must not keep the only worker from its other jobs.
const PING_TIMEOUT_MS = 5_000;
// Uploads that wait are queued as jobs, so a large portion costs nothing here.
const PENDING_PORTION = 100;
// Scanned within the round, which other jobs wait for. A round a minute makes some 7000 a day.
const RESCAN_PORTION = 5;

/** Payload of the job files.scan. */
export type ScanJob = { fileId: string; version: number };

/** The content, which must be complete: the scanner would call the rest of a file clean. */
async function* complete(content: AsyncIterable<Uint8Array>, size: number) {
  let read = 0;
  for await (const chunk of content) {
    read += chunk.byteLength;
    yield chunk;
  }
  if (read !== size) throw new Error("The stored content is not complete");
}

/**
 * Scans a version and records the result, for one that was scanned before as well. Throws when the
 * scanner does not give any, then everything stays as it is. For the worker, which acts for no
 * account.
 */
export async function scanVersion({ fileId, version }: ScanJob): Promise<void> {
  if (!isScanEnabled()) {
    await query("SELECT app.release_unscanned_file($1, $2)", [fileId, version]);
    return;
  }
  const found = await query<{ key: string; size: string }>(
    "SELECT storage_key AS key, size FROM app.file_version_to_scan($1, $2)",
    [fileId, version],
  );
  if (!found.rows[0]) return;
  const { key } = found.rows[0];
  const size = Number(found.rows[0].size);
  // Beyond the limit of the scanner, which is that of an upload. Only after the limit was lowered.
  const verdict: ScanVerdict =
    size > maxFileBytes()
      ? { state: "unscanned" }
      : await scanContent(complete(await getStorage().read(key), size));
  await query("SELECT app.record_file_scan($1, $2, $3, $4)", [
    fileId,
    version,
    verdict.state,
    verdict.state === "blocked" ? verdict.threat : null,
  ]);
}

/**
 * The job files.scan. It never stays failed: what is still pending after the last attempt, the next
 * round queues again (runScanRound).
 */
export async function runScanJob(
  job: ScanJob,
  lastAttempt: boolean,
): Promise<void> {
  try {
    if (isScanEnabled()) await pingScanner(undefined, PING_TIMEOUT_MS);
    await scanVersion(job);
  } catch (error) {
    if (!lastAttempt) throw error;
    log("error", "file scan put off", errorFields(error));
  }
}

async function scannerAnswers(): Promise<boolean> {
  try {
    await pingScanner(undefined, PING_TIMEOUT_MS);
    return true;
  } catch (error) {
    log("warn", "scanner does not answer", errorFields(error));
    return false;
  }
}

/**
 * What the worker does regularly: scan some usable versions again, then queue what waits. With the
 * scan turned off the queued jobs release what waits, and nothing is scanned again.
 */
export async function runScanRound(): Promise<void> {
  const enabled = isScanEnabled();
  if (enabled && !(await scannerAnswers())) return;
  for (let i = 0; enabled && i < RESCAN_PORTION; i++) {
    const due = await query<ScanJob>(
      `SELECT file_id AS "fileId", number AS version FROM app.claim_rescan()`,
    );
    if (!due.rows[0]) break;
    try {
      await scanVersion(due.rows[0]);
    } catch (error) {
      log("error", "file rescan failed", {
        fileId: due.rows[0].fileId,
        ...errorFields(error),
      });
      if (!(await scannerAnswers())) return;
    }
  }
  await query("SELECT app.requeue_pending_scans($1)", [PENDING_PORTION]);
}
