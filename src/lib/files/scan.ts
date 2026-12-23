import { isScanEnabled, scanContent, type ScanVerdict } from "@/lib/clamav";
import { query } from "@/lib/db";
import { getStorage } from "@/lib/storage";
import { maxFileBytes } from "./upload";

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
