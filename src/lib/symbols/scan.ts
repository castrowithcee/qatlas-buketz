import { isScanEnabled, pingScanner, scanContent } from "@/lib/clamav";
import { query } from "@/lib/db";
import { errorFields, log } from "@/lib/log";

/** The virus scan of images, for the worker, which acts for no account. */

export const SYMBOL_SCAN_JOB = "symbols.scan";
export type SymbolScanJob = { imageId: string };

const PING_TIMEOUT_MS = 5_000;
const PENDING_PORTION = 100;

const record = (imageId: string, state: string, threat: string | null = null) =>
  query("SELECT app.record_symbol_scan($1, $2, $3)", [imageId, state, threat]);

/** Throws when the scanner does not give a result, then the image keeps waiting. */
export async function scanSymbolImage({
  imageId,
}: SymbolScanJob): Promise<void> {
  if (!isScanEnabled()) {
    await record(imageId, "unscanned");
    return;
  }
  const { rows } = await query<{ content: Buffer | null }>(
    "SELECT app.symbol_image_to_scan($1) AS content",
    [imageId],
  );
  const content = rows[0]?.content;
  if (!content) return;
  const verdict = await scanContent(
    (async function* () {
      yield content;
    })(),
  );
  await record(
    imageId,
    verdict.state,
    verdict.state === "blocked" ? verdict.threat : null,
  );
}

/** Never stays failed: what is still pending after the last attempt, the next round queues again. */
export async function runSymbolScanJob(
  job: SymbolScanJob,
  lastAttempt: boolean,
): Promise<void> {
  try {
    if (isScanEnabled()) await pingScanner(undefined, PING_TIMEOUT_MS);
    await scanSymbolImage(job);
  } catch (error) {
    if (!lastAttempt) throw error;
    log("error", "scan of a symbol put off", errorFields(error));
  }
}

/** Queues what waits without a job. With the scan turned off those jobs release it. */
export async function queueSymbolScans(): Promise<void> {
  if (isScanEnabled()) {
    try {
      await pingScanner(undefined, PING_TIMEOUT_MS);
    } catch {
      // runScanRound has told of it.
      return;
    }
  }
  await query("SELECT app.requeue_symbol_scans($1)", [PENDING_PORTION]);
}
