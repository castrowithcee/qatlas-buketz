/**
 * The text of file versions. The worker reads it through the reader service, never in its own
 * process, and no transaction stays open meanwhile.
 */
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import {
  pingReader,
  readText,
  ReaderUnavailableError,
} from "@/lib/reader/client";
import {
  hintFromName,
  MAX_INPUT_BYTES,
  type TextOutcome,
  type UnreadableReason,
} from "@/lib/reader/protocol";
import { getStorage, StorageNotFoundError } from "@/lib/storage";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Break offs of a running reader after which the file is taken to be what brings it down.
const MAX_FAILURES = 3;
// New uploads wait behind one block of older versions at most.
const BLOCK = 10;

/** Queued by the database, see app.queue_file_read. */
export const READ_JOB = "files.read";

/** Payload of the job files.read. */
export type ReadJob = { fileId: string; version: number };

export type FileText = { version: number } & (
  | { status: "pending" }
  | { status: "read"; text: string; truncated: boolean }
  | { status: "empty" }
  | { status: "unreadable"; reason: UnreadableReason }
);

/**
 * State and text of a version, without one of the current version. Null when the actor does not see
 * the file or that version.
 */
export async function getFileText(
  actor: Actor,
  fileId: string,
  version?: number,
): Promise<FileText | null> {
  if (!UUID.test(fileId)) return null;
  if (version !== undefined && !(Number.isInteger(version) && version > 0)) {
    return null;
  }
  const result = await withActingAccount(actor, (client) =>
    client.query<{
      version: number;
      status: FileText["status"] | null;
      text: string | null;
      truncated: boolean | null;
      reason: UnreadableReason | null;
    }>(
      `SELECT v.number AS version, t.state AS status, t.content AS text, t.truncated, t.reason
         FROM file f
         JOIN file_version v ON v.file_id = f.id AND v.number = COALESCE($2::integer, f.version)
         LEFT JOIN file_text t ON t.file_id = v.file_id AND t.number = v.number
        WHERE f.id = $1`,
      [fileId, version ?? null],
    ),
  );
  const row = result.rows[0];
  if (!row) return null;
  const { version: number } = row;
  switch (row.status) {
    case "read":
      return {
        version: number,
        status: "read",
        text: row.text!,
        truncated: row.truncated!,
      };
    case "unreadable":
      return { version: number, status: "unreadable", reason: row.reason! };
    default:
      return { version: number, status: row.status ?? "pending" };
  }
}

async function record(
  { fileId, version }: ReadJob,
  outcome: TextOutcome,
): Promise<void> {
  await query("SELECT app.record_file_text($1, $2, $3, $4, $5, $6, $7, $8)", [
    fileId,
    version,
    outcome.status === "text" ? "read" : outcome.status,
    outcome.status === "text" ? outcome.text : null,
    outcome.status === "text" && outcome.truncated,
    outcome.status === "unreadable" ? outcome.reason : null,
    outcome.status === "text" ? (outcome.sections?.starts ?? null) : null,
    outcome.status === "text" ? (outcome.sections?.ids ?? null) : null,
  ]);
}

/**
 * Reads one version and records the result. Does nothing when there is nothing to do, also without
 * the content. Throws when it is worth another try.
 */
export async function readFileVersion(job: ReadJob): Promise<void> {
  const found = await query<{ key: string; size: string; name: string }>(
    "SELECT storage_key AS key, size, name FROM app.file_version_to_read($1, $2)",
    [job.fileId, job.version],
  );
  if (!found.rows[0]) return;
  const { key, size, name } = found.rows[0];
  if (Number(size) > MAX_INPUT_BYTES) {
    return record(job, { status: "unreadable", reason: "too-large" });
  }
  // A reader that is away says nothing about the file.
  if (!(await pingReader())) throw new ReaderUnavailableError("not reachable");
  let content;
  try {
    content = await getStorage().read(key);
  } catch (error) {
    if (error instanceof StorageNotFoundError) return;
    throw error;
  }
  let storageFailed = false;
  content.on("error", () => (storageFailed = true));
  let outcome: TextOutcome;
  try {
    outcome = await readText(content, { hint: hintFromName(name) });
  } catch (error) {
    // With a status the service answered, for example that it is busy.
    const brokeOff =
      error instanceof ReaderUnavailableError &&
      error.status === undefined &&
      !storageFailed;
    if (!brokeOff) throw error;
    const counted = await query<{ failures: number }>(
      "SELECT app.record_file_text_failure($1, $2) AS failures",
      [job.fileId, job.version],
    );
    if ((counted.rows[0]?.failures ?? 0) < MAX_FAILURES) throw error;
    outcome = { status: "unreadable", reason: "crashed" };
  } finally {
    content.destroy();
  }
  await record(job, outcome);
}

/**
 * The job files.read. It never stays failed: what is still open after the last attempt,
 * queueUnreadFiles takes up again later.
 */
export async function runReadJob(
  job: ReadJob,
  lastAttempt: boolean,
): Promise<void> {
  try {
    await readFileVersion(job);
  } catch (error) {
    if (!lastAttempt) throw error;
    log("warn", "file read put off", errorFields(error));
  }
}

/** Queues the next block of open versions without a job; returns how many. */
export async function queueUnreadFiles(): Promise<number> {
  if (!(await pingReader())) return 0;
  const queued = await query<{ count: number }>(
    "SELECT app.queue_unread_file_versions($1) AS count",
    [BLOCK],
  );
  return queued.rows[0]!.count;
}
