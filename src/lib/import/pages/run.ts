import { StorageLimitError } from "@/lib/db/storage-limit";
import { StorageNotFoundError } from "@/lib/storage";
import { ArchiveFailure } from "../archive";
import { executePages } from "./execute";
import { PageImportFailure, whileCurrent, type PageImportJob } from "./job";
import { makePagePreview } from "./preview";
import { readUpload } from "./read";
import type { PageImportError, PageImportStatus } from "./rules";

const STEPS: Partial<
  Record<PageImportStatus, (job: PageImportJob) => Promise<void>>
> = {
  reading: readUpload,
  previewing: makePagePreview,
  executing: executePages,
};

/** The one kind of job for imports of pages. The import tells what is to be done. */
export async function runPageImport(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const job = payload as PageImportJob;
  const status = await whileCurrent(job, async (client) => {
    const { rows } = await client.query<{ status: PageImportStatus }>(
      "SELECT status FROM page_import WHERE id = $1",
      [job.importId],
    );
    return rows[0]!.status;
  });
  const step = status && STEPS[status];
  if (!step) return;
  try {
    await step(job);
  } catch (error) {
    // Another try would end the same way.
    const code =
      error instanceof PageImportFailure || error instanceof ArchiveFailure
        ? error.code
        : error instanceof StorageNotFoundError
          ? "content_missing"
          : error instanceof StorageLimitError
            ? "storage_limit_reached"
            : null;
    if (code) return fail(job, code);
    if (lastAttempt) await fail(job, "internal");
    throw error;
  }
}

async function fail(job: PageImportJob, code: PageImportError): Promise<void> {
  await whileCurrent(job, (client) =>
    client.query(
      "UPDATE page_import SET status = 'failed', error_code = $2 WHERE id = $1",
      [job.importId, code],
    ),
  );
}
